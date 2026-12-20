import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  DatabaseBackup,
  Loader2,
  Lock,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  inspectSupabaseBackup,
  restoreSupabaseBackup,
  type BackupInspectResult,
  type BackupRestoreResponse,
  type SupabaseVaultSnapshot,
} from '../../services/backupService';
import { invalidateSmartCache } from '../../store/smartDataCache';
import {
  ALL_BACKUP_MODULE_IDS,
  BACKUP_MODULES,
  BACKUP_MODULE_MAP,
  computeAllModuleRecordCounts,
  expandWithModuleDependencies,
  formatBackupDateTime,
  formatBackupFileSize,
  getBackupOriginMeta,
  getIntegrityFailureMessage,
  getSmartCacheKeysForBackupModules,
  isRestoreConfirmationValid,
  resolveModuleDependencies,
  type BackupModuleId,
} from '../../utils/backupHelpers';
import { toast } from '../../utils/toastBus';

interface BackupRestoreModalProps {
  readonly snapshot: SupabaseVaultSnapshot | null;
  readonly timezone: string;
  readonly adminSessionToken?: string | null;
  readonly onClose: () => void;
  readonly onRestoreSuccess: (result: BackupRestoreResponse) => void;
}

type RestoreScopeMode = 'full' | 'selective';

export function BackupRestoreModal({
  snapshot,
  timezone,
  adminSessionToken = null,
  onClose,
  onRestoreSuccess,
}: BackupRestoreModalProps) {
  const [inspecting, setInspecting] = useState(false);
  const [inspectResult, setInspectResult] = useState<BackupInspectResult | null>(
    null,
  );
  const [inspectError, setInspectError] = useState<string | null>(null);

  const [scopeMode, setScopeMode] = useState<RestoreScopeMode>('full');
  const [selectedModules, setSelectedModules] = useState<BackupModuleId[]>([
    ...ALL_BACKUP_MODULE_IDS,
  ]);
  const [confirmationText, setConfirmationText] = useState('');

  const [restoring, setRestoring] = useState(false);
  const [restoreStage, setRestoreStage] = useState<1 | 2>(1);
  const [restoreError, setRestoreError] = useState<string | null>(null);

  useEffect(() => {
    if (!snapshot) return;
    let active = true;

    setInspecting(true);
    setInspectResult(null);
    setInspectError(null);
    setScopeMode('full');
    setSelectedModules([...ALL_BACKUP_MODULE_IDS]);
    setConfirmationText('');
    setRestoring(false);
    setRestoreStage(1);
    setRestoreError(null);

    const runInspection = async () => {
      try {
        const res = await inspectSupabaseBackup(
          snapshot.snapshot_id,
          adminSessionToken,
        );
        if (!active) return;
        setInspectResult(res);
      } catch (err) {
        if (!active) return;
        setInspectError(
          err instanceof Error
            ? err.message
            : 'Não foi possível validar a integridade do snapshot no Supabase.',
        );
      } finally {
        if (active) setInspecting(false);
      }
    };

    void runInspection();

    return () => {
      active = false;
    };
  }, [snapshot, adminSessionToken]);

  useEffect(() => {
    if (!snapshot) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !restoring) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [snapshot, restoring, onClose]);

  const moduleCounts = useMemo(
    () =>
      computeAllModuleRecordCounts(
        inspectResult?.envelope?.record_counts ??
          snapshot?.integrity.record_counts ??
          null,
      ),
    [inspectResult?.envelope?.record_counts, snapshot?.integrity.record_counts],
  );

  const dependencyCheck = useMemo(
    () => resolveModuleDependencies(selectedModules),
    [selectedModules],
  );

  const selectedRecordsTotal = useMemo(
    () => selectedModules.reduce((sum, id) => sum + (moduleCounts[id] ?? 0), 0),
    [selectedModules, moduleCounts],
  );

  if (!snapshot) return null;

  const isIntegrityValid = Boolean(
    !inspecting &&
      !inspectError &&
      inspectResult?.recognized === true &&
      inspectResult.envelope?.hmac_signature_valid === true,
  );

  const integrityFailureText =
    inspectError ??
    (inspectResult && !inspectResult.recognized
      ? getIntegrityFailureMessage(inspectResult.code, inspectResult.message)
      : null);

  const originMeta = getBackupOriginMeta(
    inspectResult?.envelope?.origin ?? snapshot.origin,
  );

  const handleSelectMode = (mode: RestoreScopeMode) => {
    setScopeMode(mode);
    if (mode === 'full') {
      setSelectedModules([...ALL_BACKUP_MODULE_IDS]);
    }
  };

  const handleToggleModule = (moduleId: BackupModuleId) => {
    setScopeMode('selective');
    setSelectedModules((prev) => {
      if (prev.includes(moduleId)) {
        return prev.filter((id) => id !== moduleId);
      }
      return ALL_BACKUP_MODULE_IDS.filter(
        (id) => prev.includes(id) || id === moduleId,
      );
    });
  };

  const handleIncludeDependencies = () => {
    setSelectedModules((prev) => expandWithModuleDependencies(prev));
  };

  const canConfirmRestore =
    isIntegrityValid &&
    selectedModules.length > 0 &&
    isRestoreConfirmationValid(confirmationText) &&
    !restoring;

  const handleConfirmRestore = async () => {
    if (!canConfirmRestore) return;
    setRestoring(true);
    setRestoreStage(1);
    setRestoreError(null);

    const stageTimer = window.setTimeout(() => {
      setRestoreStage(2);
    }, 2200);

    try {
      const response = await restoreSupabaseBackup(
        {
          snapshot_id: snapshot.snapshot_id,
          modules: selectedModules,
          confirmation_text: 'RESTAURAR',
        },
        adminSessionToken,
      );

      const cacheKeys = getSmartCacheKeysForBackupModules(selectedModules);
      invalidateSmartCache(cacheKeys, { backgroundRefresh: true });

      toast.success(
        `Restauração concluída (${response.total_restored.toLocaleString('pt-BR')} registros restaurados). Backup pré-restauração salvo no Supabase.`,
        { durationMs: 5200 },
      );

      onRestoreSuccess(response);
      onClose();
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : 'A restauração falhou e nenhuma alteração foi aplicada.';
      setRestoreError(message);
      toast.error(message);
    } finally {
      window.clearTimeout(stageTimer);
      setRestoring(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="backup-restore-modal-title"
      data-testid="backup-restore-modal"
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/80 p-0 backdrop-blur-xs sm:items-center sm:p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget && !restoring) {
          onClose();
        }
      }}
    >
      <div className="flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl border border-mq-gold/40 bg-mq-charcoal text-mq-white shadow-2xl sm:rounded-2xl">
        {/* Cabeçalho do modal */}
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-mq-border px-4 py-3.5 sm:px-5">
          <div className="flex min-w-0 items-start gap-2.5">
            <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-gold/45 bg-mq-gold/15 text-mq-gold">
              <RotateCcw size={17} aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h2
                id="backup-restore-modal-title"
                className="font-display text-base font-semibold leading-snug text-mq-white sm:text-lg"
              >
                Restauração Guiada do Sistema
              </h2>
              <p className="mt-0.5 truncate font-mono text-[11px] text-mq-muted">
                {snapshot.file_name}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={restoring}
            onClick={onClose}
            aria-label="Fechar modal de restauração"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-muted transition-colors hover:border-mq-gold/50 hover:text-mq-white disabled:opacity-40"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        {/* Corpo rolável */}
        <div className="mq-scroll-isolated min-h-0 flex-1 space-y-4 overflow-y-auto overflow-x-hidden px-4 py-4 sm:px-5">
          {/* ETAPA 1 — INSPEÇÃO AUTOMÁTICA */}
          <section
            aria-label="Etapa 1: Inspeção automática de integridade"
            className="space-y-2.5"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-mq-gold">
                1. Inspeção Automática e Integridade
              </h3>
              <span className="font-mono text-[11px] text-mq-muted tabular-nums">
                {formatBackupFileSize(snapshot.size_bytes)}
              </span>
            </div>

            {inspecting ? (
              <div
                data-testid="restore-inspecting-state"
                className="flex items-center gap-3 rounded-xl border border-mq-border bg-mq-black px-3.5 py-3 text-xs text-mq-muted"
              >
                <Loader2
                  size={16}
                  className="shrink-0 animate-spin text-mq-gold"
                  aria-hidden="true"
                />
                <span>
                  Validando checksum SHA-256 e assinatura HMAC do snapshot no
                  Cofre Supabase...
                </span>
              </div>
            ) : isIntegrityValid && inspectResult?.envelope ? (
              <div
                data-testid="restore-integrity-ok"
                className="rounded-xl border border-emerald-500/35 bg-emerald-950/25 px-3.5 py-3"
              >
                <div className="flex items-start gap-2.5">
                  <ShieldCheck
                    size={17}
                    className="mt-0.5 shrink-0 text-emerald-400"
                    aria-hidden="true"
                  />
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <p className="text-xs font-semibold text-emerald-200">
                      Snapshot oficial verificado (checksum SHA-256 e assinatura
                      HMAC íntegros)
                    </p>
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-mq-muted">
                      <span>
                        Gerado em{' '}
                        <strong className="font-mono font-medium text-mq-white tabular-nums">
                          {formatBackupDateTime(
                            inspectResult.envelope.created_at,
                            timezone,
                          )}
                        </strong>
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        Origem:{' '}
                        <strong className="font-medium text-mq-white">
                          {originMeta.label}
                        </strong>
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        Total:{' '}
                        <strong className="font-mono font-medium text-mq-gold tabular-nums">
                          {inspectResult.envelope.total_records.toLocaleString(
                            'pt-BR',
                          )}{' '}
                          registros
                        </strong>
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <div
                role="alert"
                data-testid="restore-integrity-error"
                className="rounded-xl border border-red-500/50 bg-red-950/35 px-3.5 py-3"
              >
                <div className="flex items-start gap-2.5">
                  <ShieldAlert
                    size={17}
                    className="mt-0.5 shrink-0 text-red-400"
                    aria-hidden="true"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-semibold text-red-200">
                      Restauração bloqueada por falha de integridade
                    </p>
                    <p className="mt-1 text-[11px] leading-relaxed text-red-200/90">
                      {integrityFailureText ??
                        'Este arquivo não passou na validação oficial do sistema.'}
                    </p>
                  </div>
                </div>
              </div>
            )}
          </section>

          {/* ETAPA 2 — ESCOLHA DO QUE RESTAURAR */}
          {isIntegrityValid && (
            <section
              aria-label="Etapa 2: Escolha dos módulos para restaurar"
              className="space-y-3 border-t border-mq-border pt-4"
            >
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <h3 className="text-xs font-semibold text-mq-gold">
                  2. Escolha o que Restaurar
                </h3>

                <div
                  role="group"
                  aria-label="Modo de restauração"
                  className="grid grid-cols-2 gap-1 rounded-lg border border-mq-border bg-mq-black p-1"
                >
                  <button
                    type="button"
                    disabled={restoring}
                    data-testid="restore-mode-full-btn"
                    onClick={() => handleSelectMode('full')}
                    className={`rounded-md px-2.5 py-1.5 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                      scopeMode === 'full'
                        ? 'bg-mq-gold text-mq-black'
                        : 'text-mq-muted hover:text-mq-white'
                    }`}
                  >
                    Restauração Completa
                  </button>
                  <button
                    type="button"
                    disabled={restoring}
                    data-testid="restore-mode-selective-btn"
                    onClick={() => handleSelectMode('selective')}
                    className={`rounded-md px-2.5 py-1.5 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                      scopeMode === 'selective'
                        ? 'bg-mq-gold text-mq-black'
                        : 'text-mq-muted hover:text-mq-white'
                    }`}
                  >
                    Módulos Específicos
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2">
                {BACKUP_MODULES.map((mod) => {
                  const checked = selectedModules.includes(mod.id);
                  const count = moduleCounts[mod.id] ?? 0;
                  return (
                    <label
                      key={mod.id}
                      htmlFor={`restore-mod-${mod.id}`}
                      className={`flex cursor-pointer items-start gap-3 rounded-xl border px-3 py-2.5 transition-colors ${
                        checked
                          ? 'border-mq-gold/55 bg-mq-gold/8'
                          : 'border-mq-border bg-mq-black hover:border-mq-gold/30'
                      } ${restoring ? 'pointer-events-none opacity-65' : ''}`}
                    >
                      <input
                        id={`restore-mod-${mod.id}`}
                        type="checkbox"
                        checked={checked}
                        disabled={restoring}
                        onChange={() => handleToggleModule(mod.id)}
                        className="mt-0.5 h-4 w-4 shrink-0 accent-mq-gold"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-mq-white">
                            {mod.label}
                          </span>
                          <span className="font-mono text-[11px] font-medium text-mq-gold tabular-nums">
                            {count.toLocaleString('pt-BR')} reg.
                          </span>
                        </span>
                        <span className="mt-0.5 block text-[11px] leading-relaxed text-mq-muted">
                          {mod.description}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>

              {selectedModules.length === 0 && (
                <p className="text-[11px] font-medium text-amber-300">
                  Selecione pelo menos 1 módulo para habilitar a restauração.
                </p>
              )}

              {dependencyCheck.warnings.length > 0 && (
                <div
                  data-testid="restore-dependency-warning"
                  className="rounded-xl border border-amber-400/45 bg-amber-950/30 px-3.5 py-3"
                >
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle
                      size={16}
                      className="mt-0.5 shrink-0 text-amber-300"
                      aria-hidden="true"
                    />
                    <div className="min-w-0 flex-1 space-y-2">
                      <p className="text-xs font-semibold text-amber-200">
                        Dependência recomendada detectada
                      </p>
                      <div className="space-y-1 text-[11px] leading-relaxed text-amber-100/90">
                        {dependencyCheck.warnings.map((warn) => (
                          <p key={warn.sourceModule}>
                            <strong>
                              {BACKUP_MODULE_MAP[warn.sourceModule].shortLabel}:
                            </strong>{' '}
                            {warn.reason} (sugestão:{' '}
                            {warn.missingDependencies
                              .map((d) => BACKUP_MODULE_MAP[d].shortLabel)
                              .join(', ')}
                            ).
                          </p>
                        ))}
                      </div>
                      <button
                        type="button"
                        disabled={restoring}
                        data-testid="restore-include-deps-btn"
                        onClick={handleIncludeDependencies}
                        className="inline-flex min-h-[34px] items-center justify-center rounded-lg border border-amber-300/60 bg-amber-400/15 px-3 text-[11px] font-semibold text-amber-200 transition-colors hover:bg-amber-400/25"
                      >
                        Incluir módulos dependentes automaticamente
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </section>
          )}

          {/* ETAPA 3 — BLINDAGEM E CONFIRMAÇÃO EXPLÍCITA */}
          {isIntegrityValid && (
            <section
              aria-label="Etapa 3: Blindagem e confirmação explícita"
              className="space-y-3 border-t border-mq-border pt-4"
            >
              <h3 className="text-xs font-semibold text-mq-gold">
                3. Blindagem e Confirmação Explícita
              </h3>

              <div className="rounded-xl border border-mq-gold/50 bg-mq-gold/10 px-3.5 py-3">
                <div className="flex items-start gap-2.5">
                  <Lock
                    size={16}
                    className="mt-0.5 shrink-0 text-mq-gold"
                    aria-hidden="true"
                  />
                  <ul className="space-y-1 text-[11px] leading-relaxed text-mq-white">
                    <li>
                      1. Um backup de segurança pré-restauração será criado e
                      salvo automaticamente no Cofre Supabase ANTES de alterar
                      qualquer dado.
                    </li>
                    <li>
                      2. Sua conta de Administrador e sua sessão atual serão
                      protegidas integralmente.
                    </li>
                  </ul>
                </div>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="restore-confirmation-input"
                  className="block text-xs font-medium text-mq-white"
                >
                  Para confirmar, digite{' '}
                  <span className="font-mono font-bold text-mq-gold">
                    RESTAURAR
                  </span>{' '}
                  no campo abaixo:
                </label>
                <input
                  id="restore-confirmation-input"
                  data-testid="restore-confirmation-input"
                  type="text"
                  value={confirmationText}
                  disabled={restoring}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="Digite RESTAURAR"
                  onChange={(event) => setConfirmationText(event.target.value)}
                  className="h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none disabled:opacity-50"
                />
              </div>
            </section>
          )}

          {/* PROGRESSO DURANTE A RESTAURAÇÃO */}
          {restoring && (
            <div
              role="status"
              data-testid="restore-progress-banner"
              className="rounded-xl border border-mq-gold/55 bg-mq-black px-3.5 py-3"
            >
              <div className="flex items-start gap-2.5">
                <Loader2
                  size={16}
                  className="mt-0.5 shrink-0 animate-spin text-mq-gold"
                  aria-hidden="true"
                />
                <div className="space-y-1 text-xs">
                  <p className="font-semibold text-mq-gold">
                    {restoreStage === 1
                      ? '1/2 Criando backup de segurança no Supabase...'
                      : '2/2 Restaurando módulos escolhidos com segurança...'}
                  </p>
                  <p className="text-[11px] text-mq-muted">
                    1/2 Criando backup pré-restauração no Cofre Supabase · 2/2
                    Restaurando módulos escolhidos ({selectedModules.length}{' '}
                    módulo(s), {selectedRecordsTotal.toLocaleString('pt-BR')}{' '}
                    registros)
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* ERRO REAL RETORNADO PELO SERVIDOR */}
          {restoreError && (
            <div
              role="alert"
              data-testid="restore-server-error"
              className="flex items-start gap-2.5 rounded-xl border border-red-500/50 bg-red-950/35 px-3.5 py-3 text-xs text-red-200"
            >
              <AlertTriangle
                size={16}
                className="mt-0.5 shrink-0 text-red-300"
                aria-hidden="true"
              />
              <span className="min-w-0 break-words leading-relaxed">
                {restoreError}
              </span>
            </div>
          )}
        </div>

        {/* Rodapé fixo com ações */}
        <div className="flex shrink-0 flex-col-reverse gap-2 border-t border-mq-border bg-mq-black/70 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5">
          <div className="flex items-center gap-1.5 text-[11px] text-mq-muted">
            <DatabaseBackup
              size={13}
              className="shrink-0 text-mq-gold"
              aria-hidden="true"
            />
            <span className="tabular-nums">
              {selectedModules.length} de {ALL_BACKUP_MODULE_IDS.length} módulos
              selecionados
            </span>
          </div>

          <div className="flex w-full items-center gap-2 sm:w-auto">
            <button
              type="button"
              disabled={restoring}
              onClick={onClose}
              className="inline-flex h-10 flex-1 items-center justify-center rounded-lg border border-mq-border bg-mq-black px-4 text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold/45 disabled:opacity-45 sm:flex-none whitespace-nowrap"
            >
              Cancelar
            </button>
            <button
              type="button"
              data-testid="restore-confirm-submit-btn"
              disabled={!canConfirmRestore}
              onClick={() => void handleConfirmRestore()}
              className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40 sm:flex-none whitespace-nowrap"
            >
              {restoring ? (
                <Loader2 size={14} className="animate-spin" aria-hidden="true" />
              ) : (
                <CheckCircle2 size={14} aria-hidden="true" />
              )}
              <span>
                {restoring
                  ? 'Restaurando...'
                  : 'Confirmar e Restaurar Agora'}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
