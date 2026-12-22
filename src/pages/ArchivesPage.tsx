import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  SmartScreenGate,
  TableListSkeleton,
} from '../components/ui/ScreenSkeleton';
import {
  getSmartCacheEntry,
  setSmartCache,
} from '../store/smartDataCache';
import { MQ_REALTIME_DOMAIN_EVENT } from '../hooks/useSmartRealtimeSync';
import { isArchiveEntryAllowedForDisplay } from '../utils/appointmentArchiveRules';
import { useAutoDismiss } from '../hooks/useAutoDismiss';
import {
  Archive,
  CalendarDays,
  CheckCircle2,
  Clock,
  FileText,
  Mail,
  ReceiptText,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UserX,
  X,
  XCircle,
} from 'lucide-react';
import {
  RevertCompletionModal,
  type RevertCompletionTarget,
} from '../components/admin/RevertCompletionModal';
import { PaymentReceiptModal } from '../components/common/PaymentReceiptModal';
import {
  EMPTY_ARCHIVE_LIST,
  loadArchives,
  type ArchiveCategory,
  type ArchiveItem,
  type ArchiveListResult,
} from '../services/archivesService';
import type { PaymentMethod, PaymentStatus, PaymentType } from '../types/database';
import {
  extractLgpdAccountDossier,
  formatManausDateTimeBR,
  formatPayloadEntries,
  getArchiveCategoryMeta,
  resolveArchiveDateRange,
  translatePeriodLabel,
  translateStatusLabel,
  type ArchivePeriodPreset,
} from '../utils/archivesNotifications';
import { formatPriceBRL } from '../utils/catalog';
import { resolveArchivedClientName } from '../utils/clientModeration';
import { useAdaptiveDeviceShell } from '../hooks/useAdaptiveDeviceShell';
import { useStudioClock } from '../hooks/useStudioClock';
import {
  buildArchiveDossierPdfSpec,
  buildArchivesListPdfSpec,
} from '../utils/pdfDocumentSpecs';
import { downloadStudioPdf } from '../utils/pdfStudioEngine';
import type { ReceiptFallbackInput } from '../utils/receiptFormatting';
import {
  ADMIN_PERMISSION_LABELS,
  getEnabledPermissionModules,
  normalizeAdminPermissions,
} from '../utils/adminPermissions';
import { getAdminRoleLabel } from '../utils/genderLabels';
import { formatDateBR, formatTimeShort } from '../utils/scheduling';
import { maskPhoneDisplay } from '../utils/validators';

export interface ArchivesPageProps {
  readonly isStaff: boolean;
  readonly sessionToken?: string | null;
  readonly initialCategory?: ArchiveCategory | null;
  readonly onConsumeInitialCategory?: () => void;
  readonly initialFocusArchiveId?: string | null;
  readonly onConsumeFocusArchiveId?: () => void;
}

interface ArchiveTabDefinition {
  readonly id: ArchiveCategory;
  readonly label: string;
  readonly count: number;
  readonly staffOnly?: boolean;
}

const PERIOD_OPTIONS: readonly {
  readonly id: ArchivePeriodPreset;
  readonly label: string;
}[] = [
  { id: 'all', label: 'Todos' },
  { id: 'today', label: 'Hoje' },
  { id: '7d', label: '7 dias' },
  { id: '30d', label: '30 dias' },
  { id: 'custom', label: 'Personalizado' },
];

function toneBadgeClasses(
  tone: 'gold' | 'emerald' | 'amber' | 'red' | 'sky' | 'neutral',
): string {
  switch (tone) {
    case 'emerald':
      return 'border-emerald-400/40 bg-emerald-950/50 text-emerald-200';
    case 'amber':
      return 'border-amber-400/45 bg-amber-950/50 text-amber-200';
    case 'red':
      return 'border-red-400/45 bg-red-950/55 text-red-200';
    case 'gold':
      return 'border-mq-gold/55 bg-mq-gold/15 text-mq-gold';
    case 'sky':
      return 'border-sky-400/40 bg-sky-950/45 text-sky-200';
    default:
      return 'border-mq-border bg-mq-black text-mq-muted';
  }
}

function readString(
  obj: Record<string, unknown>,
  ...keys: string[]
): string | null {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return null;
}

function readNumber(
  obj: Record<string, unknown>,
  ...keys: string[]
): number | null {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'number' && Number.isFinite(val)) return val;
    if (typeof val === 'string' && val.trim().length > 0) {
      const parsed = Number(val);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
}

function parsePaymentMethod(raw: string | null): PaymentMethod {
  if (raw === 'cash' || raw === 'card' || raw === 'pix') return raw;
  return 'pix';
}

function parsePaymentType(raw: string | null): PaymentType {
  if (raw === 'partial' || raw === 'deposit' || raw === 'full') return raw;
  return 'full';
}

function parsePaymentStatus(raw: string | null): PaymentStatus {
  if (raw === 'pending' || raw === 'refunded' || raw === 'paid') return raw;
  return 'paid';
}

type InviteArchiveStatusFilter = 'all' | 'accepted' | 'cancelled';

interface ParsedAdminInviteArchive {
  readonly inviteCode: string;
  readonly invitedName: string;
  readonly invitedEmail: string;
  readonly invitedPhone: string | null;
  readonly roleLabel: string;
  readonly finalStatus: 'accepted' | 'cancelled_expired' | 'cancelled_manual';
  readonly finalStatusLabel: string;
  readonly finalStatusTone: 'emerald' | 'amber' | 'neutral';
  readonly accessLevel: string;
  readonly accessLevelLabel: string;
  readonly moduleLabels: readonly string[];
  readonly reason: string | null;
  readonly createdAt: string | null;
  readonly resolvedAt: string | null;
  readonly resolvedDateLabel: string;
  readonly archivedAt: string;
}

function parseAdminInviteArchive(
  item: ArchiveItem,
): ParsedAdminInviteArchive | null {
  if (item.category !== 'admin_invites') return null;
  const p = item.payload ?? {};
  const inviteCode =
    readString(p, 'invite_code', 'code') ??
    item.title.replace(/^Convite de administrador\s*/i, '').trim() ??
    'ADM-——';
  const invitedName =
    readString(p, 'invited_name', 'full_name', 'name') ??
    item.subtitle ??
    'Administrador convidado';
  const invitedEmail =
    readString(p, 'invited_email', 'email') ?? item.clientLabel ?? '';
  const invitedPhone = readString(p, 'invited_phone', 'phone');
  const rawFinal = (
    readString(p, 'final_status') ??
    item.originalStatus ??
    ''
  ).toLowerCase();
  const autoCancelled = p.auto_cancelled === true;

  let finalStatus: 'accepted' | 'cancelled_expired' | 'cancelled_manual' =
    'cancelled_manual';
  let finalStatusLabel = 'Cancelado manualmente';
  let finalStatusTone: 'emerald' | 'amber' | 'neutral' = 'neutral';
  let resolvedDateLabel = 'Cancelado em';

  if (rawFinal === 'accepted') {
    finalStatus = 'accepted';
    finalStatusLabel = 'Aceito';
    finalStatusTone = 'emerald';
    resolvedDateLabel = 'Aceito em';
  } else if (
    rawFinal === 'cancelled_expired' ||
    rawFinal === 'expired' ||
    autoCancelled
  ) {
    finalStatus = 'cancelled_expired';
    finalStatusLabel = 'Cancelado automaticamente (expirado)';
    finalStatusTone = 'amber';
    resolvedDateLabel = 'Cancelado em';
  }

  const accessLevel = (readString(p, 'access_level') ?? 'custom').toLowerCase();
  const normalizedPerms = normalizeAdminPermissions(
    accessLevel === 'full' ? 'full' : 'custom',
    (p.permissions as Record<string, unknown> | null) ?? null,
  );
  const enabledMods = getEnabledPermissionModules(normalizedPerms);
  const moduleLabels = enabledMods.map(
    (mod) => ADMIN_PERMISSION_LABELS[mod.key],
  );
  const accessLevelLabel =
    accessLevel === 'full'
      ? 'Acesso total'
      : `Acesso personalizado (${moduleLabels.length} ${
          moduleLabels.length === 1 ? 'módulo' : 'módulos'
        })`;

  const roleLabel = getAdminRoleLabel('admin', {
    fullName: invitedName,
    gender: readString(p, 'invited_gender', 'gender'),
    resolvedGender: readString(p, 'resolved_gender'),
  });

  const resolvedAt =
    finalStatus === 'accepted'
      ? readString(p, 'accepted_at') ?? item.referenceDate
      : readString(p, 'cancelled_at', 'revoked_at', 'expires_at') ??
        item.referenceDate;

  return {
    inviteCode: inviteCode || 'ADM-——',
    invitedName,
    invitedEmail,
    invitedPhone,
    roleLabel,
    finalStatus,
    finalStatusLabel,
    finalStatusTone,
    accessLevel,
    accessLevelLabel,
    moduleLabels,
    reason: readString(p, 'cancellation_reason') ?? item.archiveReason,
    createdAt: readString(p, 'created_at'),
    resolvedAt,
    resolvedDateLabel,
    archivedAt: readString(p, 'archived_at') ?? item.archivedAt,
  };
}

function extractStatusTimeline(
  payload: Record<string, unknown>,
): Array<{ readonly status: string; readonly at: string; readonly note: string }> {
  const raw = Array.isArray(payload.status_history)
    ? payload.status_history
    : Array.isArray(payload.history)
      ? payload.history
      : [];

  return raw
    .filter((entry): entry is Record<string, unknown> =>
      Boolean(entry && typeof entry === 'object' && !Array.isArray(entry)),
    )
    .map((entry) => ({
      status: translateStatusLabel(entry.status ?? entry.new_status ?? ''),
      at: formatManausDateTimeBR(
        readString(entry, 'created_at', 'changed_at', 'at'),
      ),
      note: readString(entry, 'note', 'reason', 'comment') ?? '',
    }));
}

function buildReceiptFallbackFromArchive(
  item: ArchiveItem,
): { readonly paymentId: string; readonly fallback: ReceiptFallbackInput } | null {
  const p = item.payload;
  const receiptCode = readString(p, 'receipt_code');
  const paymentId =
    readString(p, 'payment_id') ??
    (item.category === 'payment_record' && item.sourceRecordId
      ? item.sourceRecordId
      : receiptCode
        ? `preview-archive-${item.id}`
        : null);

  if (!paymentId) return null;

  const amountPaid =
    readNumber(p, 'amount_paid', 'amount', 'price') ?? item.amount ?? 0;
  const amountPending = readNumber(p, 'amount_pending', 'balance_due') ?? 0;
  const totalServiceValue =
    readNumber(p, 'total_service_value', 'price', 'price_snapshot') ??
    amountPaid + amountPending;

  return {
    paymentId,
    fallback: {
      paymentId,
      appointmentId: readString(p, 'appointment_id') ?? item.sourceRecordId,
      clientName: resolveArchivedClientName(
        { ...p, clientLabel: item.clientLabel },
        'Cliente arquivado',
      ),
      serviceName: readString(p, 'service_name') ?? item.title,
      appointmentDate: readString(p, 'scheduled_date', 'appointment_date'),
      appointmentTime: readString(p, 'start_time'),
      bookingCode: readString(p, 'booking_code'),
      paymentMethod: parsePaymentMethod(readString(p, 'method', 'payment_method')),
      paymentType: parsePaymentType(readString(p, 'payment_type')),
      paymentStatus: parsePaymentStatus(readString(p, 'status')),
      amountPaid,
      amountPending,
      totalServiceValue,
      notes: item.archiveReason,
      paidAt: item.referenceDate ?? item.archivedAt,
    },
  };
}

export function ArchivesPage({
  isStaff,
  sessionToken = null,
  initialCategory = null,
  onConsumeInitialCategory,
  initialFocusArchiveId = null,
  onConsumeFocusArchiveId,
}: ArchivesPageProps) {
  const { shellMode } = useAdaptiveDeviceShell();
  const isDesktop = shellMode === 'desktop';
  const [category, setCategory] = useState<ArchiveCategory>(
    () => initialCategory ?? 'all',
  );
  const [inviteStatusFilter, setInviteStatusFilter] =
    useState<InviteArchiveStatusFilter>('all');
  const [periodPreset, setPeriodPreset] = useState<ArchivePeriodPreset>('all');
  const [customFrom, setCustomFrom] = useState<string>('');
  const [customTo, setCustomTo] = useState<string>('');
  const [searchInput, setSearchInput] = useState<string>('');
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');

  useEffect(() => {
    if (!initialCategory) return;
    setCategory(initialCategory);
    onConsumeInitialCategory?.();
  }, [initialCategory, onConsumeInitialCategory]);

  useEffect(() => {
    if (category !== 'admin_invites' && inviteStatusFilter !== 'all') {
      setInviteStatusFilter('all');
    }
  }, [category, inviteStatusFilter]);

  const archivesCacheKey = `archives:${isStaff ? 'admin' : 'client'}:${category}:${periodPreset}:${debouncedSearch}`;
  const cachedArchives = getSmartCacheEntry<ArchiveListResult>(archivesCacheKey);
  const [result, setResult] = useState<ArchiveListResult>(
    () => cachedArchives?.data ?? EMPTY_ARCHIVE_LIST,
  );
  const [loading, setLoading] = useState<boolean>(() => !cachedArchives);
  const hasLoadedOnceRef = useRef<boolean>(Boolean(cachedArchives));
  const [error, setError] = useState<string | null>(null);

  useAutoDismiss(error, () => setError(null), 6000);
  const [selectedItem, setSelectedItem] = useState<ArchiveItem | null>(null);
  const [revertTarget, setRevertTarget] =
    useState<RevertCompletionTarget | null>(null);
  const [receiptTarget, setReceiptTarget] = useState<{
    readonly paymentId: string;
    readonly fallback: ReceiptFallbackInput;
  } | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
    }, 220);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const clock = useStudioClock();

  const dateRange = useMemo(
    () => resolveArchiveDateRange(periodPreset, customFrom, customTo),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [periodPreset, customFrom, customTo, clock.todayIso],
  );

  const handleExportArchivesPdf = () => {
    const categoryMeta = getArchiveCategoryMeta(category);
    const periodLabel =
      PERIOD_OPTIONS.find((opt) => opt.id === periodPreset)?.label ?? 'Todos';
    const filterDescription = `Categoria: ${categoryMeta.label} · Período: ${periodLabel}`;
    const spec = buildArchivesListPdfSpec(
      result.items,
      filterDescription,
      new Date(clock.nowMs),
    );
    downloadStudioPdf(spec);
  };

  const handleExportSelectedArchivePdf = () => {
    if (!selectedItem) return;
    const spec = buildArchiveDossierPdfSpec(selectedItem, new Date(clock.nowMs));
    downloadStudioPdf(spec);
  };

  const fetchArchives = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const data = await loadArchives(
        { isStaff, sessionToken },
        {
          category,
          search: debouncedSearch || undefined,
          dateFrom: dateRange.dateFrom,
          dateTo: dateRange.dateTo,
          limit: 100,
        },
      );
      hasLoadedOnceRef.current = true;
      setResult(data);
      setSmartCache(archivesCacheKey, data, {
        realtimeTables: ['appointments', 'payments'],
      });
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Não foi possível carregar os arquivos.',
      );
    } finally {
      setLoading(false);
    }
  }, [
    archivesCacheKey,
    category,
    dateRange.dateFrom,
    dateRange.dateTo,
    debouncedSearch,
    isStaff,
    sessionToken,
  ]);

  useEffect(() => {
    const cached = getSmartCacheEntry<ArchiveListResult>(archivesCacheKey);
    if (cached) {
      hasLoadedOnceRef.current = true;
      setResult(cached.data);
      setLoading(false);
      if (cached.stale) {
        void fetchArchives(true);
      }
      return;
    }
    void fetchArchives(false);
  }, [archivesCacheKey, fetchArchives]);

  useEffect(() => {
    const onRealtimeDomain = (event: Event) => {
      const detail = (event as CustomEvent<{ keys?: string[] }>).detail;
      if (
        !detail?.keys ||
        detail.keys.some(
          (k) =>
            k === 'archives' ||
            k === 'archived_appointments' ||
            k.startsWith('archives:') ||
            k === 'appointments',
        )
      ) {
        void fetchArchives(true);
      }
    };
    window.addEventListener(MQ_REALTIME_DOMAIN_EVENT, onRealtimeDomain);
    return () => {
      window.removeEventListener(MQ_REALTIME_DOMAIN_EVENT, onRealtimeDomain);
    };
  }, [fetchArchives]);

  // Se veio de uma notificação apontando para um arquivo específico, abre o detalhe
  useEffect(() => {
    if (!initialFocusArchiveId || loading) return;
    const match = result.items.find(
      (item) =>
        item.id === initialFocusArchiveId ||
        item.sourceRecordId === initialFocusArchiveId,
    );
    if (match) {
      setSelectedItem(match);
      onConsumeFocusArchiveId?.();
    }
  }, [initialFocusArchiveId, loading, onConsumeFocusArchiveId, result.items]);

  // Fecha o modal com Escape
  useEffect(() => {
    if (!selectedItem) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setSelectedItem(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedItem]);

  const tabs: ArchiveTabDefinition[] = useMemo(() => {
    const base: ArchiveTabDefinition[] = [
      { id: 'all', label: 'Todos', count: result.counters.total },
      {
        id: 'appointment_completed',
        label: 'Concluídos',
        count: result.counters.completed,
      },
      {
        id: 'appointment_cancelled',
        label: 'Cancelados',
        count: result.counters.cancelled,
      },
      {
        id: 'appointment_deleted',
        label: 'Excluídos',
        count: result.counters.deleted,
      },
    ];
    if (isStaff) {
      base.push({
        id: 'client_account_deleted',
        label: 'Contas Excluídas (LGPD)',
        count: result.counters.clientDeleted,
        staffOnly: true,
      });
      base.push({
        id: 'admin_invites',
        label: 'Convites de Administradores',
        count: result.counters.adminInvites,
        staffOnly: true,
      });
    }
    if (isStaff || result.counters.other > 0) {
      base.push({
        id: 'other',
        label: 'Outros Registros',
        count: result.counters.other,
      });
    }
    return base;
  }, [isStaff, result.counters]);

  const displayedItems = useMemo(() => {
    const safeItems = result.items.filter((item) =>
      isArchiveEntryAllowedForDisplay(item),
    );
    if (category !== 'admin_invites' || inviteStatusFilter === 'all') {
      return safeItems;
    }
    return safeItems.filter((item) => {
      const parsed = parseAdminInviteArchive(item);
      if (!parsed) return false;
      if (inviteStatusFilter === 'accepted') {
        return parsed.finalStatus === 'accepted';
      }
      return parsed.finalStatus !== 'accepted';
    });
  }, [category, inviteStatusFilter, result.items]);

  const renderCategoryIcon = (cat: string) => {
    switch (cat) {
      case 'appointment_completed':
        return <CheckCircle2 size={15} className="text-emerald-300" aria-hidden="true" />;
      case 'appointment_cancelled':
        return <XCircle size={15} className="text-amber-300" aria-hidden="true" />;
      case 'appointment_deleted':
        return <Trash2 size={15} className="text-red-300" aria-hidden="true" />;
      case 'client_account_deleted':
        return <UserX size={15} className="text-mq-gold" aria-hidden="true" />;
      case 'admin_invites':
        return <Mail size={15} className="text-mq-gold" aria-hidden="true" />;
      case 'payment_record':
        return <ReceiptText size={15} className="text-sky-300" aria-hidden="true" />;
      default:
        return <FileText size={15} className="text-mq-muted" aria-hidden="true" />;
    }
  };

  const selectedReceiptCandidate = useMemo(
    () => (selectedItem ? buildReceiptFallbackFromArchive(selectedItem) : null),
    [selectedItem],
  );

  const selectedInviteArchive = useMemo(
    () => (selectedItem ? parseAdminInviteArchive(selectedItem) : null),
    [selectedItem],
  );

  const selectedLgpdDossier = useMemo(() => {
    if (!selectedItem || selectedItem.category !== 'client_account_deleted') {
      return null;
    }
    return extractLgpdAccountDossier(
      selectedItem.payload,
      selectedItem.clientLabel,
      selectedItem.archiveReason,
    );
  }, [selectedItem]);

  const selectedTimeline = useMemo(
    () => (selectedItem ? extractStatusTimeline(selectedItem.payload) : []),
    [selectedItem],
  );

  const selectedExtraFields = useMemo(() => {
    if (!selectedItem) return [];
    return formatPayloadEntries(selectedItem.payload, [
      'booking_code',
      'service_name',
      'client_name',
      'full_name',
      'scheduled_date',
      'appointment_date',
      'start_time',
      'end_time',
      'period',
      'price',
      'price_snapshot',
      'status',
      'cancellation_reason',
      'archive_reason',
      'reason',
      'anonymized_label',
    ]);
  }, [selectedItem]);

  if (loading && !hasLoadedOnceRef.current) {
    return (
      <SmartScreenGate
        isInitialLoading={true}
        skeleton={<TableListSkeleton rows={6} />}
        error={error}
        onRetry={() => {
          void fetchArchives(false);
        }}
      >
        {null}
      </SmartScreenGate>
    );
  }

  return (
    <section
      data-testid="archives-page"
      className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-mq-black text-mq-white"
    >
      {/* Cabeçalho fixo: Título, busca, seletor de período e abas com contadores */}
      <header className="shrink-0 border-b border-mq-border bg-mq-charcoal px-3 py-3 sm:px-5 sm:py-3.5">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-2.5">
          <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
            <div className="flex w-full min-w-0 flex-1 items-center gap-2.5 md:w-auto">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-gold/45 bg-mq-black text-mq-gold">
                <Archive size={18} aria-hidden="true" />
              </span>
              <div className="min-w-0 flex-1">
                <h1 className="truncate font-display text-lg font-semibold leading-tight text-mq-white sm:text-xl">
                  {isStaff ? 'Arquivos do Sistema' : 'Meus Arquivos'}
                </h1>
              </div>
            </div>

            <div className="flex w-full shrink-0 flex-nowrap items-center gap-2 md:w-auto">
              <button
                type="button"
                onClick={handleExportArchivesPdf}
                disabled={loading || result.items.length === 0}
                data-testid="archives-export-pdf-btn"
                aria-label="Exportar arquivos em PDF"
                className="inline-flex h-9 flex-1 min-w-0 items-center justify-center gap-1.5 rounded-lg border border-mq-gold/55 bg-mq-black px-3 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black disabled:opacity-50 whitespace-nowrap md:flex-none"
              >
                <FileText size={13} className="shrink-0" aria-hidden="true" />
                <span className="truncate">Exportar PDF</span>
              </button>

              <button
                type="button"
                onClick={() => void fetchArchives()}
                disabled={loading}
                aria-label="Atualizar arquivos"
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-black text-xs font-medium text-mq-white transition-colors hover:border-mq-gold/60 hover:text-mq-gold disabled:opacity-50 md:w-auto md:px-3"
              >
                <RefreshCw
                  size={13}
                  className={loading ? 'animate-spin text-mq-gold' : ''}
                  aria-hidden="true"
                />
                <span className="hidden md:inline">Atualizar</span>
              </button>
            </div>
          </div>

          {/* Barra de Busca + Período */}
          <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
            <div className="relative flex-1">
              <Search
                size={15}
                className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-mq-muted"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
                placeholder="Buscar por código, cliente, serviço ou motivo..."
                aria-label="Buscar nos arquivos"
                className="h-9 w-full rounded-lg border border-mq-border bg-mq-black pr-3 pl-9 text-xs text-mq-white placeholder:text-mq-muted/70 focus:border-mq-gold focus:outline-none sm:text-sm"
              />
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="hidden items-center gap-1 text-[11px] font-medium text-mq-muted xl:inline-flex">
                <CalendarDays size={13} aria-hidden="true" />
                Período:
              </span>
              {PERIOD_OPTIONS.map((opt) => {
                const active = periodPreset === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setPeriodPreset(opt.id)}
                    className={`h-8 rounded-lg border px-2.5 text-[11px] font-medium transition-colors whitespace-nowrap ${
                      active
                        ? 'border-mq-gold bg-mq-gold text-mq-black font-semibold'
                        : 'border-mq-border bg-mq-black text-mq-muted hover:border-mq-gold/50 hover:text-mq-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Datas personalizadas */}
          {periodPreset === 'custom' && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-mq-border bg-mq-black/70 px-3 py-2">
              <label className="flex items-center gap-1.5 text-[11px] text-mq-muted">
                <span>De</span>
                <input
                  type="date"
                  value={customFrom}
                  onChange={(e) => setCustomFrom(e.target.value)}
                  className="h-8 rounded-md border border-mq-border bg-mq-charcoal px-2 text-xs text-mq-white [color-scheme:dark] focus:border-mq-gold focus:outline-none"
                />
              </label>
              <label className="flex items-center gap-1.5 text-[11px] text-mq-muted">
                <span>Até</span>
                <input
                  type="date"
                  value={customTo}
                  onChange={(e) => setCustomTo(e.target.value)}
                  className="h-8 rounded-md border border-mq-border bg-mq-charcoal px-2 text-xs text-mq-white [color-scheme:dark] focus:border-mq-gold focus:outline-none"
                />
              </label>
              {(customFrom || customTo) && (
                <button
                  type="button"
                  onClick={() => {
                    setCustomFrom('');
                    setCustomTo('');
                  }}
                  className="ml-auto text-[11px] font-medium text-mq-gold hover:underline"
                >
                  Limpar datas
                </button>
              )}
            </div>
          )}

          {/* Abas de categoria com contadores reais */}
          <div
            role="tablist"
            aria-label="Categorias de arquivo"
            className="flex items-center gap-1.5 overflow-x-auto pb-0.5"
          >
            {tabs.map((tab) => {
              const active = category === tab.id;
              return (
                <button
                  key={tab.id}
                  role="tab"
                  type="button"
                  data-testid={`archive-tab-${tab.id}`}
                  aria-selected={active}
                  onClick={() => setCategory(tab.id)}
                  className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors whitespace-nowrap ${
                    active
                      ? 'border-mq-gold bg-mq-gold/15 text-mq-gold font-semibold'
                      : 'border-mq-border bg-mq-black text-mq-muted hover:border-mq-gold/40 hover:text-mq-white'
                  }`}
                >
                  <span>{tab.label}</span>
                  <span
                    className={`rounded px-1.5 py-0.5 font-mono text-[10px] tabular-nums ${
                      active
                        ? 'bg-mq-gold text-mq-black font-bold'
                        : 'bg-mq-charcoal text-mq-muted'
                    }`}
                  >
                    {tab.count}
                  </span>
                </button>
              );
            })}
          </div>

          {category === 'admin_invites' && (
            <div
              data-testid="archive-invites-status-filter"
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-mq-border bg-mq-black/70 px-3 py-2"
            >
              <span className="text-[11px] font-medium text-mq-muted">
                Convites de administradores arquivados automaticamente após 24h:
              </span>
              <div className="flex items-center gap-1.5">
                {(
                  [
                    { id: 'all', label: 'Todos' },
                    { id: 'accepted', label: 'Aceitos' },
                    { id: 'cancelled', label: 'Cancelados' },
                  ] as const
                ).map((opt) => {
                  const active = inviteStatusFilter === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`archive-invites-filter-${opt.id}`}
                      aria-pressed={active}
                      onClick={() => setInviteStatusFilter(opt.id)}
                      className={`h-7 rounded-md border px-2.5 text-[11px] font-semibold transition-colors ${
                        active
                          ? 'border-mq-gold bg-mq-gold text-mq-black'
                          : 'border-mq-border bg-mq-charcoal text-mq-muted hover:border-mq-gold/50 hover:text-mq-white'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </header>

      {/* Lista com rolagem isolada */}
      <div className="mq-scroll-isolated min-h-0 flex-1 overflow-y-auto px-3 py-3 sm:px-5 sm:py-4">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-2.5">
          {error && (
            <div
              role="alert"
              className="flex items-center justify-between gap-3 rounded-lg border border-red-400/45 bg-red-950/40 px-4 py-3 text-xs text-red-200"
            >
              <span>{error}</span>
              <button
                type="button"
                onClick={() => void fetchArchives()}
                className="shrink-0 rounded-md border border-red-300/40 px-2.5 py-1 font-semibold hover:bg-red-900/40"
              >
                Tentar novamente
              </button>
            </div>
          )}

          {loading ? (
            <div className="space-y-2.5 py-2">
              {[0, 1, 2, 3].map((idx) => (
                <div
                  key={idx}
                  className="h-20 animate-pulse rounded-xl border border-mq-border bg-mq-charcoal/70"
                />
              ))}
            </div>
          ) : displayedItems.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-mq-border bg-mq-charcoal/50 px-6 py-12 text-center">
              <Archive
                size={28}
                className="text-mq-gold/70"
                aria-hidden="true"
              />
              <p className="mt-3 text-sm font-semibold text-mq-white">
                {category === 'admin_invites'
                  ? 'Nenhum convite arquivado neste filtro'
                  : 'Nenhum registro arquivado neste filtro'}
              </p>
              <p className="mt-1 max-w-md text-xs text-mq-muted">
                {category === 'admin_invites'
                  ? 'Convites aceitos ou cancelados são movidos automaticamente para cá após 24 horas.'
                  : debouncedSearch || periodPreset !== 'all' || category !== 'all'
                    ? 'Altere a busca, o período ou a aba selecionada para visualizar outros registros arquivados.'
                    : 'Atendimentos concluídos, cancelados, excluídos e registros históricos aparecem automaticamente aqui.'}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-2">
              {displayedItems.map((item) => {
                const inviteRecord = parseAdminInviteArchive(item);
                if (inviteRecord) {
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-testid="archive-invite-card"
                      onClick={() => setSelectedItem(item)}
                      className="group flex w-full flex-col gap-2 rounded-xl border border-mq-border bg-mq-charcoal p-3.5 text-left transition-colors hover:border-mq-gold/65 hover:bg-mq-charcoal/90 focus:border-mq-gold focus:outline-none"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-mq-gold/40 bg-mq-black">
                            <Mail
                              size={14}
                              className="text-mq-gold"
                              aria-hidden="true"
                            />
                          </span>
                          <span className="rounded border border-mq-gold/50 bg-mq-gold/10 px-1.5 py-0.5 font-mono text-[10.5px] font-bold text-mq-gold">
                            {inviteRecord.inviteCode}
                          </span>
                        </div>
                        <span
                          className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[10px] font-semibold ${toneBadgeClasses(
                            inviteRecord.finalStatusTone,
                          )}`}
                        >
                          {inviteRecord.finalStatusLabel}
                        </span>
                      </div>

                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-mq-white group-hover:text-mq-gold">
                          {inviteRecord.invitedName}
                        </p>
                        <p className="mt-0.5 truncate text-xs text-mq-muted">
                          {inviteRecord.invitedEmail}
                          {inviteRecord.invitedPhone
                            ? ` · ${maskPhoneDisplay(inviteRecord.invitedPhone)}`
                            : ''}
                          {` · ${inviteRecord.roleLabel}`}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-1">
                        <span className="rounded border border-mq-gold/35 bg-mq-black px-1.5 py-0.5 text-[10px] font-semibold text-mq-gold">
                          {inviteRecord.accessLevelLabel}
                        </span>
                        {inviteRecord.accessLevel === 'custom' &&
                          inviteRecord.moduleLabels.slice(0, 4).map((label) => (
                            <span
                              key={label}
                              className="rounded border border-mq-border bg-mq-black px-1.5 py-0.5 text-[10px] text-mq-white/80"
                            >
                              {label}
                            </span>
                          ))}
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-mq-border/70 pt-2 text-[10.5px] text-mq-muted">
                        <span className="truncate">
                          {inviteRecord.resolvedDateLabel}:{' '}
                          {formatManausDateTimeBR(inviteRecord.resolvedAt)}
                        </span>
                        <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[10px] tabular-nums">
                          <Clock size={11} aria-hidden="true" />
                          Arquivado: {formatManausDateTimeBR(inviteRecord.archivedAt)}
                        </span>
                      </div>
                    </button>
                  );
                }

                const meta = getArchiveCategoryMeta(item.category);
                return (
                  <button
                    key={item.id}
                    type="button"
                    data-testid="archive-item-card"
                    onClick={() => setSelectedItem(item)}
                    className="group flex w-full flex-col gap-2 rounded-xl border border-mq-border bg-mq-charcoal p-3.5 text-left transition-colors hover:border-mq-gold/65 hover:bg-mq-charcoal/90 focus:border-mq-gold focus:outline-none"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-mq-border bg-mq-black">
                          {renderCategoryIcon(item.category)}
                        </span>
                        <span
                          className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${toneBadgeClasses(
                            meta.tone,
                          )}`}
                        >
                          {meta.shortLabel}
                        </span>
                      </div>
                      {item.amount !== null && Number.isFinite(item.amount) && (
                        <span className="shrink-0 font-mono text-xs font-semibold text-mq-gold tabular-nums">
                          {formatPriceBRL(item.amount)}
                        </span>
                      )}
                    </div>

                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-mq-white group-hover:text-mq-gold">
                        {item.title}
                      </p>
                      {item.subtitle && (
                        <p className="mt-0.5 truncate text-xs text-mq-muted">
                          {item.subtitle}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-mq-border/70 pt-2 text-[11px] text-mq-muted">
                      <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
                        {item.isAnonymized && (
                          <ShieldCheck
                            size={13}
                            className="shrink-0 text-mq-gold"
                            aria-hidden="true"
                          />
                        )}
                        <span className="truncate font-medium text-mq-white/90">
                          {resolveArchivedClientName(item, 'Cliente arquivado')}
                        </span>
                      </span>
                      <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[10px] tabular-nums">
                        <Clock size={11} aria-hidden="true" />
                        {formatManausDateTimeBR(item.archivedAt)}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Modal / Drawer de Detalhes do Arquivo (100% humano, zero JSON cru) */}
      {selectedItem && (
        <div
          className={`fixed inset-0 z-50 flex justify-center bg-black/75 ${
            isDesktop ? 'items-center p-6' : 'items-end p-0'
          }`}
          onClick={() => setSelectedItem(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="archive-detail-title"
            data-testid="archive-detail-modal"
            onClick={(event) => event.stopPropagation()}
            className={`flex max-h-[88dvh] w-full flex-col overflow-hidden border border-mq-gold/50 bg-mq-charcoal text-mq-white shadow-2xl ${
              isDesktop ? 'max-w-3xl rounded-2xl' : 'rounded-t-2xl'
            }`}
          >
            {/* Cabeçalho do Modal */}
            <div className="flex shrink-0 items-start justify-between gap-3 border-b border-mq-border bg-mq-black px-4 py-3.5 sm:px-5">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${toneBadgeClasses(
                      getArchiveCategoryMeta(selectedItem.category).tone,
                    )}`}
                  >
                    {getArchiveCategoryMeta(selectedItem.category).label}
                  </span>
                  <span className="font-mono text-[11px] text-mq-muted tabular-nums">
                    Arquivado em {formatManausDateTimeBR(selectedItem.archivedAt)}
                  </span>
                </div>
                <h2
                  id="archive-detail-title"
                  className="mt-1.5 text-base font-semibold text-mq-white sm:text-lg"
                >
                  {selectedItem.title}
                </h2>
                {selectedItem.subtitle && (
                  <p className="mt-0.5 text-xs text-mq-muted">
                    {selectedItem.subtitle}
                  </p>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleExportSelectedArchivePdf}
                  data-testid="archive-detail-pdf-btn"
                  aria-label="Baixar dossiê em PDF"
                  className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-mq-gold/60 bg-mq-black px-2.5 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black"
                >
                  <FileText size={14} aria-hidden="true" />
                  <span className="hidden sm:inline">Baixar PDF</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedItem(null)}
                  aria-label="Fechar detalhes do arquivo"
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted transition-colors hover:border-mq-gold hover:text-mq-gold"
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </div>
            </div>

            {/* Conteúdo do Modal com rolagem isolada */}
            <div className="mq-scroll-isolated min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:px-5">
              {/* Caso 0: Convite de Administrador Arquivado */}
              {selectedInviteArchive ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-mq-gold/45 bg-mq-black px-4 py-3">
                    <div>
                      <p className="text-[11px] text-mq-muted">
                        Código do convite
                      </p>
                      <p className="mt-0.5 font-mono text-base font-bold text-mq-gold">
                        {selectedInviteArchive.inviteCode}
                      </p>
                    </div>
                    <span
                      className={`inline-flex items-center rounded-md border px-2.5 py-1 text-xs font-semibold ${toneBadgeClasses(
                        selectedInviteArchive.finalStatusTone,
                      )}`}
                    >
                      {selectedInviteArchive.finalStatusLabel}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <div className="rounded-lg border border-mq-border bg-mq-black px-3.5 py-2.5">
                      <p className="text-[11px] text-mq-muted">
                        {selectedInviteArchive.roleLabel}
                      </p>
                      <p className="mt-0.5 text-sm font-semibold text-mq-white">
                        {selectedInviteArchive.invitedName}
                      </p>
                    </div>
                    <div className="rounded-lg border border-mq-border bg-mq-black px-3.5 py-2.5">
                      <p className="text-[11px] text-mq-muted">E-mail</p>
                      <p className="mt-0.5 break-all font-mono text-xs font-medium text-mq-white">
                        {selectedInviteArchive.invitedEmail}
                      </p>
                    </div>
                    {selectedInviteArchive.invitedPhone && (
                      <div className="rounded-lg border border-mq-border bg-mq-black px-3.5 py-2.5">
                        <p className="text-[11px] text-mq-muted">Telefone</p>
                        <p className="mt-0.5 font-mono text-xs font-medium text-mq-white">
                          {maskPhoneDisplay(selectedInviteArchive.invitedPhone)}
                        </p>
                      </div>
                    )}
                    <div className="rounded-lg border border-mq-border bg-mq-black px-3.5 py-2.5">
                      <p className="text-[11px] text-mq-muted">
                        Nível de acesso
                      </p>
                      <p className="mt-0.5 text-sm font-semibold text-mq-gold">
                        {selectedInviteArchive.accessLevelLabel}
                      </p>
                    </div>
                  </div>

                  {selectedInviteArchive.accessLevel === 'custom' &&
                    selectedInviteArchive.moduleLabels.length > 0 && (
                      <div className="rounded-xl border border-mq-border bg-mq-black px-4 py-3">
                        <p className="text-[11px] font-semibold uppercase tracking-wide text-mq-gold">
                          Módulos liberados no convite
                        </p>
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {selectedInviteArchive.moduleLabels.map((label) => (
                            <span
                              key={label}
                              className="rounded-md border border-mq-border bg-mq-charcoal px-2 py-0.5 text-xs text-mq-white"
                            >
                              {label}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    <div className="rounded-lg border border-mq-border bg-mq-black px-3.5 py-2.5">
                      <p className="text-[11px] text-mq-muted">Criado em</p>
                      <p className="mt-0.5 font-mono text-xs text-mq-white tabular-nums">
                        {selectedInviteArchive.createdAt
                          ? formatManausDateTimeBR(selectedInviteArchive.createdAt)
                          : '—'}
                      </p>
                    </div>
                    <div className="rounded-lg border border-mq-border bg-mq-black px-3.5 py-2.5">
                      <p className="text-[11px] text-mq-muted">
                        {selectedInviteArchive.resolvedDateLabel}
                      </p>
                      <p className="mt-0.5 font-mono text-xs text-mq-white tabular-nums">
                        {selectedInviteArchive.resolvedAt
                          ? formatManausDateTimeBR(
                              selectedInviteArchive.resolvedAt,
                            )
                          : '—'}
                      </p>
                    </div>
                    <div className="rounded-lg border border-mq-border bg-mq-black px-3.5 py-2.5">
                      <p className="text-[11px] text-mq-muted">Arquivado em</p>
                      <p className="mt-0.5 font-mono text-xs text-mq-gold tabular-nums">
                        {formatManausDateTimeBR(
                          selectedInviteArchive.archivedAt,
                        )}
                      </p>
                    </div>
                  </div>

                  {selectedInviteArchive.reason && (
                    <div className="rounded-xl border border-mq-border bg-mq-black px-4 py-3">
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-mq-gold">
                        Motivo registrado
                      </p>
                      <p className="mt-1 text-xs leading-relaxed text-mq-white/90 sm:text-sm">
                        {selectedInviteArchive.reason}
                      </p>
                    </div>
                  )}
                </>
              ) : selectedLgpdDossier ? (
                <>
                  <div className="flex items-start gap-3 rounded-xl border border-mq-gold/50 bg-mq-gold/10 p-3.5 text-xs leading-relaxed text-mq-white">
                    <ShieldAlert
                      size={18}
                      className="mt-0.5 shrink-0 text-mq-gold"
                      aria-hidden="true"
                    />
                    <div>
                      <p className="font-semibold text-mq-gold">
                        Registro em Conformidade LGPD
                      </p>
                      <p className="mt-0.5 text-mq-white/90">
                        Dados pessoais apagados definitivamente a pedido do
                        titular; histórico operacional preservado de forma
                        anônima.
                      </p>
                    </div>
                  </div>

                  {/* Identificador e Motivo */}
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <div className="rounded-lg border border-mq-border bg-mq-black px-3.5 py-2.5">
                      <p className="text-[11px] text-mq-muted">
                        Identificador anonimizado
                      </p>
                      <p className="mt-0.5 font-mono text-sm font-semibold text-mq-gold">
                        {selectedLgpdDossier.anonymizedLabel}
                      </p>
                    </div>
                    <div className="rounded-lg border border-mq-border bg-mq-black px-3.5 py-2.5">
                      <p className="text-[11px] text-mq-muted">Motivo</p>
                      <p className="mt-0.5 text-sm font-medium text-mq-white">
                        {selectedLgpdDossier.reason}
                      </p>
                    </div>
                  </div>

                  {/* Contadores do Dossiê */}
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <div className="rounded-lg border border-mq-border bg-mq-black px-3 py-2.5">
                      <p className="text-[10px] uppercase tracking-wide text-mq-muted">
                        Atendimentos
                      </p>
                      <p className="mt-1 font-mono text-base font-bold text-mq-white tabular-nums">
                        {selectedLgpdDossier.totalAppointments}
                      </p>
                    </div>
                    <div className="rounded-lg border border-mq-border bg-mq-black px-3 py-2.5">
                      <p className="text-[10px] uppercase tracking-wide text-mq-muted">
                        Concluídos
                      </p>
                      <p className="mt-1 font-mono text-base font-bold text-emerald-300 tabular-nums">
                        {selectedLgpdDossier.completedCount}
                      </p>
                    </div>
                    <div className="rounded-lg border border-mq-border bg-mq-black px-3 py-2.5">
                      <p className="text-[10px] uppercase tracking-wide text-mq-muted">
                        Cancelados
                      </p>
                      <p className="mt-1 font-mono text-base font-bold text-amber-300 tabular-nums">
                        {selectedLgpdDossier.cancelledCount}
                      </p>
                    </div>
                    <div className="rounded-lg border border-mq-border bg-mq-black px-3 py-2.5">
                      <p className="text-[10px] uppercase tracking-wide text-mq-muted">
                        Total movimentado
                      </p>
                      <p className="mt-1 font-mono text-base font-bold text-mq-gold tabular-nums">
                        {formatPriceBRL(selectedLgpdDossier.totalFinancial)}
                      </p>
                    </div>
                  </div>

                  {/* Tabela cronológica anônima */}
                  <div>
                    <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-mq-gold">
                      Histórico Cronológico Anonimizado
                    </h3>
                    {selectedLgpdDossier.history.length === 0 ? (
                      <p className="rounded-lg border border-mq-border bg-mq-black px-3.5 py-3 text-xs text-mq-muted">
                        Nenhum atendimento anterior registrado para este
                        titular.
                      </p>
                    ) : isDesktop ? (
                      <div className="overflow-x-auto rounded-lg border border-mq-border bg-mq-black">
                        <table className="w-full min-w-[460px] text-left text-xs">
                          <thead className="border-b border-mq-border bg-mq-charcoal/80 text-[10px] uppercase tracking-wide text-mq-muted">
                            <tr>
                              <th className="px-3 py-2">Código</th>
                              <th className="px-3 py-2">Serviço</th>
                              <th className="px-3 py-2">Data e Horário</th>
                              <th className="px-3 py-2">Status</th>
                              <th className="px-3 py-2 text-right">Valor</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-mq-border/60">
                            {selectedLgpdDossier.history.map((row, index) => (
                              <tr key={`${row.bookingCode}-${index}`}>
                                <td className="px-3 py-2 font-mono text-[11px] text-mq-gold">
                                  {row.bookingCode}
                                </td>
                                <td className="px-3 py-2 font-medium text-mq-white">
                                  {row.serviceName}
                                </td>
                                <td className="px-3 py-2 font-mono text-[11px] text-mq-muted tabular-nums">
                                  {row.dateLabel} · {row.timeLabel}
                                </td>
                                <td className="px-3 py-2 text-mq-white/90">
                                  {row.statusLabel}
                                </td>
                                <td className="px-3 py-2 text-right font-mono text-mq-gold tabular-nums">
                                  {row.amount !== null
                                    ? formatPriceBRL(row.amount)
                                    : '—'}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {selectedLgpdDossier.history.map((row, index) => (
                          <article
                            key={`${row.bookingCode}-${index}`}
                            className="rounded-lg border border-mq-border bg-mq-black px-3 py-2.5"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <p className="text-xs font-semibold text-mq-white">
                                  {row.serviceName}
                                </p>
                                <p className="mt-0.5 font-mono text-[11px] text-mq-gold">
                                  {row.bookingCode}
                                </p>
                              </div>
                              <span className="shrink-0 font-mono text-xs font-semibold text-mq-gold tabular-nums">
                                {row.amount !== null
                                  ? formatPriceBRL(row.amount)
                                  : '—'}
                              </span>
                            </div>
                            <div className="mt-1.5 flex items-center justify-between gap-2 border-t border-mq-border/50 pt-1.5 text-[11px] text-mq-muted">
                              <span className="font-mono tabular-nums">
                                {row.dateLabel} · {row.timeLabel}
                              </span>
                              <span>{row.statusLabel}</span>
                            </div>
                          </article>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              ) : (
                <>
                  {/* Caso 2: Agendamento ou Registro Geral */}
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <div className="rounded-lg border border-mq-border bg-mq-black px-3.5 py-2.5">
                      <p className="text-[11px] text-mq-muted">Cliente</p>
                      <p className="mt-0.5 text-sm font-semibold text-mq-white">
                        {selectedItem.clientLabel || 'Não informado'}
                      </p>
                    </div>
                    <div className="rounded-lg border border-mq-border bg-mq-black px-3.5 py-2.5">
                      <p className="text-[11px] text-mq-muted">
                        Status registrado
                      </p>
                      <p className="mt-0.5 text-sm font-semibold text-mq-white">
                        {translateStatusLabel(
                          selectedItem.originalStatus ??
                            readString(selectedItem.payload, 'status'),
                        )}
                      </p>
                    </div>

                    {readString(selectedItem.payload, 'booking_code') && (
                      <div className="rounded-lg border border-mq-border bg-mq-black px-3.5 py-2.5">
                        <p className="text-[11px] text-mq-muted">
                          Código da reserva
                        </p>
                        <p className="mt-0.5 font-mono text-sm font-semibold text-mq-gold">
                          {readString(selectedItem.payload, 'booking_code')}
                        </p>
                      </div>
                    )}

                    {(readString(
                      selectedItem.payload,
                      'scheduled_date',
                      'appointment_date',
                    ) ||
                      selectedItem.referenceDate) && (
                      <div className="rounded-lg border border-mq-border bg-mq-black px-3.5 py-2.5">
                        <p className="text-[11px] text-mq-muted">
                          Data e Horário
                        </p>
                        <p className="mt-0.5 font-mono text-sm font-medium text-mq-white tabular-nums">
                          {(() => {
                            const dt = readString(
                              selectedItem.payload,
                              'scheduled_date',
                              'appointment_date',
                            );
                            const st = readString(
                              selectedItem.payload,
                              'start_time',
                            );
                            const et = readString(
                              selectedItem.payload,
                              'end_time',
                            );
                            if (dt) {
                              const dateBr = formatDateBR(dt);
                              const timePart = st
                                ? et
                                  ? `${formatTimeShort(st)} às ${formatTimeShort(et)}`
                                  : formatTimeShort(st)
                                : '';
                              return timePart
                                ? `${dateBr} · ${timePart}`
                                : dateBr;
                            }
                            return formatManausDateTimeBR(
                              selectedItem.referenceDate,
                            );
                          })()}
                        </p>
                      </div>
                    )}

                    {readString(selectedItem.payload, 'period') && (
                      <div className="rounded-lg border border-mq-border bg-mq-black px-3.5 py-2.5">
                        <p className="text-[11px] text-mq-muted">Turno</p>
                        <p className="mt-0.5 text-sm font-medium text-mq-white">
                          {translatePeriodLabel(selectedItem.payload.period)}
                        </p>
                      </div>
                    )}

                    {selectedItem.amount !== null &&
                      Number.isFinite(selectedItem.amount) && (
                        <div className="rounded-lg border border-mq-border bg-mq-black px-3.5 py-2.5">
                          <p className="text-[11px] text-mq-muted">Valor</p>
                          <p className="mt-0.5 font-mono text-sm font-semibold text-mq-gold tabular-nums">
                            {formatPriceBRL(selectedItem.amount)}
                          </p>
                        </div>
                      )}
                  </div>

                  {/* Motivo de arquivamento / cancelamento */}
                  {(selectedItem.archiveReason ||
                    readString(
                      selectedItem.payload,
                      'cancellation_reason',
                      'reason',
                    )) && (
                    <div className="rounded-xl border border-mq-border bg-mq-black px-4 py-3">
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-mq-gold">
                        Motivo registrado
                      </p>
                      <p className="mt-1 text-xs leading-relaxed text-mq-white/90 sm:text-sm">
                        {readString(
                          selectedItem.payload,
                          'cancellation_reason',
                          'reason',
                        ) ?? selectedItem.archiveReason}
                      </p>
                    </div>
                  )}

                  {/* Linha do tempo de status */}
                  {selectedTimeline.length > 0 && (
                    <div>
                      <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-mq-gold">
                        Linha do Tempo do Atendimento
                      </h3>
                      <ol className="space-y-2 rounded-xl border border-mq-border bg-mq-black p-3.5">
                        {selectedTimeline.map((step, index) => (
                          <li
                            key={`${step.status}-${index}`}
                            className="flex items-start gap-2.5 text-xs"
                          >
                            <span className="mt-1 h-2 w-2 shrink-0 rounded-full bg-mq-gold" />
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="font-semibold text-mq-white">
                                  {step.status}
                                </span>
                                <span className="font-mono text-[10px] text-mq-muted tabular-nums">
                                  {step.at}
                                </span>
                              </div>
                              {step.note && (
                                <p className="mt-0.5 text-mq-muted">
                                  {step.note}
                                </p>
                              )}
                            </div>
                          </li>
                        ))}
                      </ol>
                    </div>
                  )}

                  {/* Demais informações traduzidas (nunca JSON cru) */}
                  {selectedExtraFields.length > 0 && (
                    <div>
                      <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-mq-muted">
                        Informações Complementares
                      </h3>
                      <dl className="grid grid-cols-1 gap-2 rounded-xl border border-mq-border bg-mq-black p-3.5 sm:grid-cols-2">
                        {selectedExtraFields.map((entry) => (
                          <div key={entry.label} className="min-w-0">
                            <dt className="text-[11px] text-mq-muted">
                              {entry.label}
                            </dt>
                            <dd className="mt-0.5 break-words text-xs font-medium text-mq-white">
                              {entry.value}
                            </dd>
                          </div>
                        ))}
                      </dl>
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Rodapé do Modal */}
            <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-mq-border bg-mq-black px-4 py-3 sm:px-5">
              {isStaff &&
                selectedItem.category === 'appointment_completed' &&
                selectedItem.sourceRecordId && (
                  <button
                    type="button"
                    data-testid="archive-revert-completion-btn"
                    onClick={() => {
                      const payload = selectedItem.payload ?? {};
                      const scheduledDate =
                        readString(payload, 'scheduled_date', 'appointment_date') ??
                        selectedItem.archivedAt.slice(0, 10);
                      const startTime =
                        readString(payload, 'start_time', 'appointment_time') ??
                        '09:00';
                      const actualCompletionDate = readString(
                        payload,
                        'actual_completion_date',
                      );
                      setRevertTarget({
                        id: selectedItem.sourceRecordId as string,
                        clientName: selectedItem.clientLabel || 'Cliente',
                        serviceName:
                          readString(payload, 'service_name') ||
                          selectedItem.title,
                        scheduledDate,
                        startTime,
                        actualCompletionDate,
                      });
                    }}
                    className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-amber-400/55 bg-amber-950/35 px-3.5 text-xs font-semibold text-amber-200 transition-colors hover:bg-amber-950/65"
                  >
                    <RotateCcw size={14} aria-hidden="true" />
                    <span>Reverter Conclusão</span>
                  </button>
                )}
              {selectedReceiptCandidate && (
                <button
                  type="button"
                  onClick={() => setReceiptTarget(selectedReceiptCandidate)}
                  className="inline-flex h-10 items-center gap-2 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90"
                >
                  <ReceiptText size={15} aria-hidden="true" />
                  <span>Abrir Recibo em Imagem (PNG)</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setSelectedItem(null)}
                className="inline-flex h-10 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal px-4 text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold/60 hover:text-mq-gold"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal oficial de recibo PNG reutilizado */}
      <PaymentReceiptModal
        open={Boolean(receiptTarget)}
        paymentId={receiptTarget?.paymentId ?? null}
        fallback={receiptTarget?.fallback ?? null}
        sessionToken={sessionToken}
        audience={isStaff ? 'admin' : 'client'}
        onClose={() => setReceiptTarget(null)}
      />

      {/* Modal de reversão de conclusão acidental */}
      <RevertCompletionModal
        open={Boolean(revertTarget)}
        target={revertTarget}
        sessionToken={sessionToken}
        onClose={() => setRevertTarget(null)}
        onReverted={() => {
          setSelectedItem(null);
          void fetchArchives();
        }}
      />
    </section>
  );
}
