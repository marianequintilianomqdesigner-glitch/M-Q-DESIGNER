import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  ClientsCrmSkeleton,
  SmartScreenGate,
} from '../ui/ScreenSkeleton';
import { MQ_REALTIME_DOMAIN_EVENT } from '../../hooks/useSmartRealtimeSync';
import {
  getSmartCacheEntry,
  invalidateSmartCache,
} from '../../store/smartDataCache';
import { isCachedValueFresh } from '../../utils/queryCache';
import { resolveEffectiveClientAccountStatus } from '../../utils/scheduleBlockRules';
import {
  AlertCircle,
  AlertTriangle,
  Award,
  CalendarClock,
  CheckCircle2,
  ClipboardList,
  FileText,
  Gift,
  HeartHandshake,
  Loader2,
  Lock,
  Mail,
  MessageCircle,
  Phone,
  Pin,
  PinOff,
  ReceiptText,
  RefreshCw,
  Save,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Trash2,
  UserCheck,
  UserPlus,
  UserX,
  Workflow,
  X,
} from 'lucide-react';
import { useAdaptiveDeviceShell } from '../../hooks/useAdaptiveDeviceShell';
import { useAutoDismiss } from '../../hooks/useAutoDismiss';
import { useClientExperienceConfig } from '../../hooks/useClientExperienceConfig';
import { useFinancialSync } from '../../hooks/useFinancialSync';
import {
  redeemAdminClientLoyaltyReward,
  sendAdminClientReactivation,
} from '../../services/clientExperienceService';
import {
  formatReactivationTemplate,
  isClientInactiveByThreshold,
} from '../../utils/clientExperienceConfig';
import { translateSupabaseError } from '../../lib/safeSupabaseCall';
import {
  deleteAdminClientHistoryItemRpc,
  fetchAdminClientHistoryFastRpc,
  fetchAdminPreRegisteredClients,
} from '../../services/appointmentsService';
import {
  resolveChargedAmount,
  type FastHistoryItemRecord,
} from '../../utils/historyFinancialSync';
import { sendDirectMessage } from '../../services/directMessagesService';
import { useDirectTypingIndicator } from '../../services/directMessagesTyping';
import { findActiveTypingForChat, formatTypingShortLabel } from '../../utils/typingIndicator';
import {
  createAdminClientNote,
  deleteAdminClientNote,
  fetchAdminClientDetail,
  fetchAdminCrm,
  peekCachedAdminCrm,
  toggleAdminClientNotePin,
  type AdminClientDetailPayload,
  type AdminCrmPayload,
} from '../../services/financeService';
import {
  FALLBACK_PRIVACY_CLAUSES,
  fetchLegalDocumentsBundle,
  type PrivacyPolicyClauseRecord,
} from '../../services/legalDocumentsService';
import {
  banAndEraseClientAccount,
  blockClientAccount,
  unblockClientAccount,
} from '../../services/moderationService';
import {
  fetchClientTechnicalSheet,
  TECHNICAL_SHAPE_PRESETS,
  upsertClientTechnicalSheet,
  type ClientTechnicalSheet,
  type ClientTechnicalSheetDraft,
} from '../../services/studioRetentionService';
import { formatPriceBRL } from '../../utils/catalog';
import {
  buildTelHref,
  filterClientsPredictive,
  formatMaskedCpf,
  formatMaskedPhone,
  type CrmClientSummary,
} from '../../utils/crmFinance';
import { hasAtLeastOneLetter } from '../../utils/messaging';
import {
  buildCrmClientDossierPdfSpec,
  buildCrmDirectoryPdfSpec,
} from '../../utils/pdfDocumentSpecs';
import { downloadStudioPdf } from '../../utils/pdfStudioEngine';
import {
  APPOINTMENT_STATUS_LABELS,
  formatDateBR,
  formatTimeShort,
  STUDIO_TIMEZONE,
  toStudioIsoDate,
  type PreRegisteredClientRecord,
} from '../../utils/scheduling';
import type { ReceiptFallbackInput } from '../../utils/receiptFormatting';
import { toast } from '../../utils/toastBus';
import {
  computeTemporaryBlockUntilIso,
  countActiveFutureAppointments,
  isClientBannedStatus,
  isClientBlockedStatus,
  partitionCrmClientsByModeration,
} from '../../utils/clientModeration';
import {
  matchesPortalAccessFilter,
  resolvePortalVisitPresentation,
  type PortalAccessFilter,
} from '../../utils/clientVisits';
import { PaymentReceiptModal } from '../common/PaymentReceiptModal';
import {
  AdminPreRegistrationModal,
  ContactChannelBadge,
  PreRegisteredDeleteConfirmModal,
} from './PreRegistrationChannelControls';
import { AdminClientFlowsPage } from './AdminClientFlowsPage';

interface AdminCrmViewProps {
  readonly sessionToken?: string | null;
  readonly onOpenConversation?: (params: {
    readonly conversationId?: string | null;
    readonly clientId?: string | null;
  }) => void;
}

type DossierTab =
  | 'dados'
  | 'ficha_tecnica'
  | 'historico'
  | 'anotacoes'
  | 'contato'
  | 'seguranca';

const EMPTY_TECHNICAL_DRAFT: ClientTechnicalSheetDraft = {
  preferredShape: '',
  preferredGelBrand: '',
  preferredGelShade: '',
  nailPlateType: '',
  allergiesSensitivities: '',
  lastServiceNotes: '',
};

function formatManausReleaseDate(days: number): string {
  const safeDays = Math.max(1, Math.min(365, Math.floor(days || 1)));
  const release = new Date(Date.now() + safeDays * 24 * 60 * 60 * 1000);
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      timeZone: STUDIO_TIMEZONE,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(release);
  } catch {
    return release.toLocaleString('pt-BR');
  }
}

function formatIsoManaus(iso: string | null | undefined): string {
  if (!iso) return '—';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      timeZone: STUDIO_TIMEZONE,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(ts));
  } catch {
    return iso;
  }
}

export function AdminCrmView({
  sessionToken = null,
  onOpenConversation,
}: AdminCrmViewProps) {
  const { shellMode } = useAdaptiveDeviceShell();
  const isDesktop = shellMode === 'desktop';
  const cached = peekCachedAdminCrm();
  const cachedPreRegEntry = getSmartCacheEntry<PreRegisteredClientRecord[]>(
    'pre_registered_clients',
  );

  const [crmPayload, setCrmPayload] = useState<AdminCrmPayload | null>(
    () => cached ?? null,
  );
  const [loading, setLoading] = useState<boolean>(!cached);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Busca preditiva fixa + filtro de status (incluindo Pré-cadastros, Bloqueadas e Banidas)
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<
    'all' | 'active' | 'inactive' | 'blocked' | 'banned' | 'prereg'
  >('all');
  const [portalAccessFilter, setPortalAccessFilter] =
    useState<PortalAccessFilter>('all');
  const [preRegisteredClients, setPreRegisteredClients] = useState<
    PreRegisteredClientRecord[]
  >(() => cachedPreRegEntry?.data ?? cached?.preRegisteredClients ?? []);
  const hasLoadedPreRegRef = useRef<boolean>(
    Boolean(cachedPreRegEntry && !cachedPreRegEntry.stale),
  );
  const mountedRef = useRef<boolean>(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const [preRegModalOpen, setPreRegModalOpen] = useState<boolean>(false);
  const [deletePreRegTarget, setDeletePreRegTarget] =
    useState<PreRegisteredClientRecord | null>(null);
  const [showClientFlows, setShowClientFlows] = useState<boolean>(false);

  // Ficha Individual da Cliente (Drawer em 5 abas)
  const [selectedClient, setSelectedClient] = useState<CrmClientSummary | null>(
    null,
  );
  const [dossierTab, setDossierTab] = useState<DossierTab>('dados');
  const [detail, setDetail] = useState<AdminClientDetailPayload | null>(null);
  const [fastHistoryItems, setFastHistoryItems] = useState<
    FastHistoryItemRecord[] | null
  >(null);
  const [detailLoading, setDetailLoading] = useState<boolean>(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  // Ficha Técnica CRM (restrita ao Admin)
  const [technicalSheet, setTechnicalSheet] =
    useState<ClientTechnicalSheet | null>(null);
  const [technicalDraft, setTechnicalDraft] = useState<ClientTechnicalSheetDraft>(
    EMPTY_TECHNICAL_DRAFT,
  );
  const [savingTechnicalSheet, setSavingTechnicalSheet] =
    useState<boolean>(false);

  useAutoDismiss(errorMsg, () => setErrorMsg(null), 6000);
  useAutoDismiss(detailError, () => setDetailError(null), 6000);
  const [receiptTarget, setReceiptTarget] = useState<{
    readonly paymentId: string;
    readonly fallback: ReceiptFallbackInput;
  } | null>(null);

  // Formulário de Anotações Privadas (restrito à equipe)
  const [newNoteText, setNewNoteText] = useState<string>('');
  const [newNotePinned, setNewNotePinned] = useState<boolean>(false);
  const [savingNote, setSavingNote] = useState<boolean>(false);
  const [confirmDeleteNoteId, setConfirmDeleteNoteId] = useState<string | null>(
    null,
  );

  // Exclusão de item do histórico de atendimentos (somente Admin)
  const [confirmDeleteHistoryId, setConfirmDeleteHistoryId] = useState<
    string | null
  >(null);
  const [deleteHistoryFinancial, setDeleteHistoryFinancial] =
    useState<boolean>(false);
  const [deletingHistoryId, setDeletingHistoryId] = useState<string | null>(null);

  // Mensagem direta para o Portal da Cliente (sincronizada com Central de Mensagens)
  const [portalMessageText, setPortalMessageText] = useState<string>('');
  const [sendingPortalMessage, setSendingPortalMessage] = useState<boolean>(false);
  const [lastConversationId, setLastConversationId] = useState<string | null>(null);
  const {
    typingMap: crmTypingMap,
    notifyTyping: notifyCrmTyping,
    stopTyping: stopCrmTyping,
  } = useDirectTypingIndicator({
    viewerRole: 'admin',
    senderName: 'Administração',
  });

  // Moderação (Bloquear / Desbloquear / Banir preservando o histórico)
  const [policyClauses, setPolicyClauses] = useState<
    readonly PrivacyPolicyClauseRecord[]
  >(FALLBACK_PRIVACY_CLAUSES);
  const [blockType, setBlockType] = useState<'temporary' | 'indefinite'>('temporary');
  const [blockDurationMode, setBlockDurationMode] = useState<'days' | 'date'>('days');
  const [blockDays, setBlockDays] = useState<number>(7);
  const [blockUntilDate, setBlockUntilDate] = useState<string>('');
  const [blockClauseCode, setBlockClauseCode] = useState<string>('CL-03');
  const [blockReasonNote, setBlockReasonNote] = useState<string>('');
  const [blockCancelFutureAppointments, setBlockCancelFutureAppointments] =
    useState<boolean>(true);
  const [moderationBusy, setModerationBusy] = useState<boolean>(false);
  const [banModalStep, setBanModalStep] = useState<0 | 1 | 2>(0);
  const [banClauseCode, setBanClauseCode] = useState<string>('CL-05');
  const [banReasonNote, setBanReasonNote] = useState<string>('');
  const [banConfirmChecked, setBanConfirmChecked] = useState<boolean>(false);

  // Controle Admin: Limite de inatividade, Resgate Fidelidade e Reativação via Robô
  const { config: experienceConfig } = useClientExperienceConfig();
  const reactivationCfg =
    experienceConfig.retention_and_booking_config.reactivation;
  const inactivityThresholdDays = reactivationCfg.inactivity_days_threshold;
  const [loyaltyRedeemNote, setLoyaltyRedeemNote] = useState<string>('');
  const [loyaltyRedeemBusy, setLoyaltyRedeemBusy] = useState<boolean>(false);
  const [reactivationOpen, setReactivationOpen] = useState<boolean>(false);
  const [reactivationSubject, setReactivationSubject] = useState<string>('');
  const [reactivationMessage, setReactivationMessage] = useState<string>('');
  const [reactivationBusy, setReactivationBusy] = useState<boolean>(false);

  const hasCrmDataRef = useRef<boolean>(Boolean(crmPayload));
  useEffect(() => {
    hasCrmDataRef.current = Boolean(crmPayload);
  }, [crmPayload]);

  const loadCrm = useCallback(
    async (force = false) => {
      if (force) setRefreshing(true);
      else if (!hasCrmDataRef.current) setLoading(true);
      setErrorMsg(null);
      try {
        const [crmResult, preResult] = await Promise.allSettled([
          fetchAdminCrm(sessionToken, { force }),
          fetchAdminPreRegisteredClients(sessionToken),
        ]);
        if (!mountedRef.current) return;
        if (crmResult.status === 'rejected') {
          throw crmResult.reason;
        }
        setCrmPayload(crmResult.value);
        if (preResult.status === 'fulfilled') {
          hasLoadedPreRegRef.current = true;
          setPreRegisteredClients(preResult.value);
        } else {
          if (crmResult.value.preRegisteredClients) {
            hasLoadedPreRegRef.current = true;
            setPreRegisteredClients(crmResult.value.preRegisteredClients);
          }
          setErrorMsg(
            translateSupabaseError(
              preResult.reason,
              'Não foi possível atualizar a lista de pré-cadastros.',
            ),
          );
        }
      } catch (err) {
        if (!mountedRef.current) return;
        setErrorMsg(
          translateSupabaseError(err, 'Falha ao carregar lista de clientes.'),
        );
      } finally {
        if (mountedRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [sessionToken],
  );

  useEffect(() => {
    const preEntry = getSmartCacheEntry<PreRegisteredClientRecord[]>(
      'pre_registered_clients',
    );
    const preNeedsLoad = !hasLoadedPreRegRef.current || !preEntry || preEntry.stale;
    const crmNeedsLoad = !hasCrmDataRef.current || !isCachedValueFresh('finance:crm');
    if (crmNeedsLoad || preNeedsLoad) {
      // Dispara automaticamente clientes cadastrados e pré-cadastrados em paralelo
      void loadCrm(false);
    }
    void fetchLegalDocumentsBundle()
      .then((bundle) => {
        if (mountedRef.current && bundle.clauses.length > 0) {
          setPolicyClauses(bundle.clauses);
        }
      })
      .catch(() => undefined);

    const onRealtimeDomain = (event: Event) => {
      const detail = (event as CustomEvent<{ keys?: string[] }>).detail;
      if (
        !detail?.keys ||
        detail.keys.some(
          (k) =>
            k.startsWith('admin:crm') ||
            k.startsWith('finance:crm') ||
            k.startsWith('pre_registered_clients'),
        )
      ) {
        void loadCrm(true);
      }
    };
    window.addEventListener(MQ_REALTIME_DOMAIN_EVENT, onRealtimeDomain);
    return () => {
      window.removeEventListener(MQ_REALTIME_DOMAIN_EVENT, onRealtimeDomain);
    };
  }, [sessionToken, loadCrm]);

  const openDossier = async (client: CrmClientSummary) => {
    setSelectedClient(client);
    setDossierTab('dados');
    setNewNoteText('');
    setNewNotePinned(false);
    setConfirmDeleteNoteId(null);
    setConfirmDeleteHistoryId(null);
    setDeleteHistoryFinancial(true);
    setFastHistoryItems(null);
    setPortalMessageText('');
    setLastConversationId(null);
    setBanModalStep(0);
    setBanConfirmChecked(false);
    setBanReasonNote('');
    setLoyaltyRedeemNote('');
    setReactivationOpen(false);
    setReactivationSubject(reactivationCfg.default_bot_subject);
    setReactivationMessage(
      formatReactivationTemplate(
        reactivationCfg.default_bot_message,
        client.fullName,
      ),
    );
    setBlockReasonNote(client.blockedReasonNote ?? '');
    setBlockDurationMode('days');
    setBlockUntilDate('');
    setBlockCancelFutureAppointments(true);
    if (client.blockedClauseCode) {
      setBlockClauseCode(client.blockedClauseCode);
    }
    setDetailError(null);
    setDetailLoading(true);
    setTechnicalSheet(null);
    setTechnicalDraft(EMPTY_TECHNICAL_DRAFT);
    try {
      const [data, sheet, fastHistory] = await Promise.all([
        fetchAdminClientDetail(client.id, sessionToken),
        fetchClientTechnicalSheet(client.id).catch(() => null),
        fetchAdminClientHistoryFastRpc(client.id, 50).catch(() => null),
      ]);
      setDetail(data);
      setFastHistoryItems(fastHistory);
      if (sheet) {
        setTechnicalSheet(sheet);
        setTechnicalDraft({
          preferredShape: sheet.preferredShape,
          preferredGelBrand: sheet.preferredGelBrand,
          preferredGelShade: sheet.preferredGelShade,
          nailPlateType: sheet.nailPlateType,
          allergiesSensitivities: sheet.allergiesSensitivities,
          lastServiceNotes: sheet.lastServiceNotes,
        });
      }
    } catch (err) {
      setDetailError(
        translateSupabaseError(
          err,
          'Não foi possível carregar a ficha da cliente.',
        ),
      );
    } finally {
      setDetailLoading(false);
    }
  };

  const handleSaveTechnicalSheet = async (event: FormEvent) => {
    event.preventDefault();
    if (!selectedClient || savingTechnicalSheet) return;
    setSavingTechnicalSheet(true);
    setDetailError(null);
    try {
      const saved = await upsertClientTechnicalSheet(
        selectedClient.id,
        technicalDraft,
      );
      setTechnicalSheet(saved);
      setTechnicalDraft({
        preferredShape: saved.preferredShape,
        preferredGelBrand: saved.preferredGelBrand,
        preferredGelShade: saved.preferredGelShade,
        nailPlateType: saved.nailPlateType,
        allergiesSensitivities: saved.allergiesSensitivities,
        lastServiceNotes: saved.lastServiceNotes,
      });
      toast.success('Ficha técnica salva com sucesso.');
    } catch (err) {
      const msg = translateSupabaseError(
        err,
        'Não foi possível salvar a ficha técnica da cliente.',
      );
      setDetailError(msg);
      toast.error(msg);
    } finally {
      setSavingTechnicalSheet(false);
    }
  };

  const refreshSelectedDossier = useCallback(async () => {
    if (!selectedClient) return;
    try {
      const [data, fastHistory] = await Promise.all([
        fetchAdminClientDetail(selectedClient.id, sessionToken),
        fetchAdminClientHistoryFastRpc(selectedClient.id, 50).catch(() => null),
      ]);
      setDetail(data);
      if (fastHistory !== null) {
        setFastHistoryItems(fastHistory);
      }
      void loadCrm(true);
    } catch (err) {
      setDetailError(
        translateSupabaseError(
          err,
          'Não foi possível atualizar os dados da cliente.',
        ),
      );
    }
  }, [selectedClient, sessionToken, loadCrm]);

  useFinancialSync({
    enabled: true,
    onRefresh: () => {
      void loadCrm(true);
      if (selectedClient) {
        void refreshSelectedDossier();
      }
    },
  });

  const expiredTempBlockRevalidatedRef = useRef<Set<string>>(new Set());

  const clientsWithDynamicActivity = useMemo(() => {
    const base = crmPayload?.clients ?? [];
    const nowMs = Date.now();
    return base.map((client) => {
      const effectiveAccount = resolveEffectiveClientAccountStatus(
        client.accountStatus,
        client.blockedUntil,
        nowMs,
      );
      const normalizedAccountFields = effectiveAccount.isExpiredTemporaryBlock
        ? {
            accountStatus: 'active' as const,
            blockedUntil: null,
          }
        : {};
      if (!client.lastVisitDate) {
        return effectiveAccount.isExpiredTemporaryBlock
          ? { ...client, ...normalizedAccountFields }
          : client;
      }
      const inactiveByRule = isClientInactiveByThreshold(
        client.lastVisitDate,
        inactivityThresholdDays,
      );
      return {
        ...client,
        ...normalizedAccountFields,
        activityStatus: (inactiveByRule ? 'inactive' : 'active') as
          | 'active'
          | 'inactive',
      };
    });
  }, [crmPayload?.clients, inactivityThresholdDays]);

  // Frente 3: se o cache exibir cliente com bloqueio temporário já vencido,
  // revalida silenciosamente no banco em segundo plano sem travar a UI.
  useEffect(() => {
    const nowMs = Date.now();
    const expiredIds: string[] = [];
    for (const client of crmPayload?.clients ?? []) {
      const effective = resolveEffectiveClientAccountStatus(
        client.accountStatus,
        client.blockedUntil,
        nowMs,
      );
      if (effective.isExpiredTemporaryBlock) {
        const key = `${client.id}:${client.blockedUntil ?? ''}`;
        if (!expiredTempBlockRevalidatedRef.current.has(key)) {
          expiredTempBlockRevalidatedRef.current.add(key);
          expiredIds.push(client.id);
        }
      }
    }

    const detailClient = detail?.client;
    let detailNeedsRefresh = false;
    if (detailClient) {
      const effectiveDetail = resolveEffectiveClientAccountStatus(
        detailClient.accountStatus,
        detailClient.blockedUntil,
        nowMs,
      );
      if (effectiveDetail.isExpiredTemporaryBlock) {
        const key = `detail:${detailClient.id}:${detailClient.blockedUntil ?? ''}`;
        if (!expiredTempBlockRevalidatedRef.current.has(key)) {
          expiredTempBlockRevalidatedRef.current.add(key);
          detailNeedsRefresh = true;
        }
      }
    }

    if (expiredIds.length > 0 || detailNeedsRefresh) {
      invalidateSmartCache(['admin:crm', 'finance:crm'], {
        backgroundRefresh: true,
      });
      void loadCrm(true);
      if (
        detailNeedsRefresh ||
        (selectedClient && expiredIds.includes(selectedClient.id))
      ) {
        void refreshSelectedDossier();
      }
    }
  }, [crmPayload?.clients, detail?.client, selectedClient, loadCrm, refreshSelectedDossier]);

  const partitionedClients = useMemo(
    () => partitionCrmClientsByModeration(clientsWithDynamicActivity),
    [clientsWithDynamicActivity],
  );

  const filteredClients = useMemo(() => {
    const sourceList =
      statusFilter === 'banned'
        ? partitionedClients.banned
        : partitionedClients.nonBanned;
    const byQuery = filterClientsPredictive(sourceList, searchQuery);
    const byStatus =
      statusFilter === 'all' || statusFilter === 'prereg' || statusFilter === 'banned'
        ? byQuery
        : statusFilter === 'blocked'
          ? byQuery.filter((c) => isClientBlockedStatus(c.accountStatus))
          : byQuery.filter((c) => c.activityStatus === statusFilter);
    if (portalAccessFilter === 'all' || statusFilter === 'prereg') {
      return byStatus;
    }
    return byStatus.filter((c) =>
      matchesPortalAccessFilter(
        {
          lastPortalVisitAt: c.lastPortalVisitAt,
          daysSinceLastVisit: c.daysSinceLastVisit,
          inactivityStatus: c.inactivityStatus,
        },
        portalAccessFilter,
      ),
    );
  }, [partitionedClients, searchQuery, statusFilter, portalAccessFilter]);

  const portalAccessCounts = useMemo(() => {
    const base =
      statusFilter === 'banned'
        ? partitionedClients.banned
        : partitionedClients.nonBanned;
    let active = 0;
    let inactive = 0;
    let neverAccessed = 0;
    for (const c of base) {
      const pres = resolvePortalVisitPresentation({
        lastPortalVisitAt: c.lastPortalVisitAt,
        portalVisitsCount: c.portalVisitsCount,
        daysSinceLastVisit: c.daysSinceLastVisit,
        inactivityStatus: c.inactivityStatus,
      });
      if (pres.status === 'active') active += 1;
      else if (pres.status === 'inactive' || pres.status === 'attention') {
        inactive += 1;
      } else {
        neverAccessed += 1;
      }
    }
    return { total: base.length, active, inactive, neverAccessed };
  }, [partitionedClients, statusFilter]);

  const pendingPreRegistered = useMemo(
    () =>
      preRegisteredClients.filter(
        (p) => (p.status ?? 'pending') === 'pending' && !p.claimedUserId,
      ),
    [preRegisteredClients],
  );

  const filteredPreRegistered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return pendingPreRegistered;
    return pendingPreRegistered.filter((p) => {
      const hay =
        `${p.firstName} ${p.phone ?? ''} ${p.contactChannel}`.toLowerCase();
      return hay.includes(q);
    });
  }, [pendingPreRegistered, searchQuery]);

  const activeCount = useMemo(
    () =>
      partitionedClients.nonBanned.filter((c) => c.activityStatus === 'active')
        .length,
    [partitionedClients.nonBanned],
  );
  const inactiveCount = useMemo(
    () =>
      partitionedClients.nonBanned.filter((c) => c.activityStatus === 'inactive')
        .length,
    [partitionedClients.nonBanned],
  );
  const blockedCount = partitionedClients.blocked.length;
  const bannedCount = partitionedClients.banned.length;

  const detailAppointments = detail?.appointments ?? [];
  const detailNotes = detail?.notes ?? [];
  const displayHistoryEntries = useMemo(() => {
    if (fastHistoryItems !== null) {
      return fastHistoryItems.map((item) => ({
        id: item.appointmentId || item.id,
        serviceName: item.serviceName,
        scheduledDate: item.scheduledDate,
        startTime: item.startTime,
        status: item.status,
        chargedAmount: resolveChargedAmount({
          amountPaid: item.amountPaid,
          chargedAmount: item.amount,
        }),
        hasFinancialEntry: item.hasFinancialEntry,
      }));
    }
    const paymentByApt = new Map<string, number>();
    for (const pay of detail?.payments ?? []) {
      if (!pay.appointmentId || pay.status === 'refunded') continue;
      const recorded = pay.amountPaid > 0 ? pay.amountPaid : pay.amountPending;
      if (recorded > 0) {
        paymentByApt.set(
          pay.appointmentId,
          (paymentByApt.get(pay.appointmentId) ?? 0) + recorded,
        );
      }
    }
    return detailAppointments.map((apt) => {
      const recordedPay = paymentByApt.get(apt.id);
      return {
        id: apt.id,
        serviceName: apt.serviceName,
        scheduledDate: apt.scheduledDate,
        startTime: apt.startTime,
        status: apt.status,
        chargedAmount: resolveChargedAmount({
          paymentAmountPaid: recordedPay,
          price: apt.price,
        }),
        hasFinancialEntry: Boolean(recordedPay && recordedPay > 0),
      };
    });
  }, [detail?.payments, detailAppointments, fastHistoryItems]);

  const confirmDeleteHistoryTarget = useMemo(
    () =>
      confirmDeleteHistoryId
        ? displayHistoryEntries.find(
            (entry) => entry.id === confirmDeleteHistoryId,
          ) ?? null
        : null,
    [confirmDeleteHistoryId, displayHistoryEntries],
  );

  const activeFutureAppointmentsCount = useMemo(
    () =>
      countActiveFutureAppointments(
        detailAppointments,
        toStudioIsoDate(new Date()),
      ),
    [detailAppointments],
  );

  const handleSaveNote = async (event: FormEvent) => {
    event.preventDefault();
    if (!selectedClient || newNoteText.trim().length < 2) return;
    setSavingNote(true);
    setDetailError(null);
    try {
      await createAdminClientNote(
        {
          clientId: selectedClient.id,
          noteText: newNoteText.trim(),
          isPinned: newNotePinned,
        },
        sessionToken,
      );
      setNewNoteText('');
      setNewNotePinned(false);
      toast.success('Anotação salva na ficha da cliente.');
      void refreshSelectedDossier();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao salvar anotação.';
      setDetailError(msg);
      toast.error(msg);
    } finally {
      setSavingNote(false);
    }
  };

  const handleTogglePin = async (noteId: string, currentPinned: boolean) => {
    setDetailError(null);
    try {
      await toggleAdminClientNotePin(noteId, !currentPinned, sessionToken);
      toast.success(currentPinned ? 'Anotação desafixada.' : 'Anotação fixada no topo.');
      void refreshSelectedDossier();
    } catch (err) {
      const msg = translateSupabaseError(
        err,
        'Não foi possível fixar/desafixar a anotação.',
      );
      setDetailError(msg);
      toast.error(msg);
    }
  };

  const handleDeleteNote = async (noteId: string) => {
    setDetailError(null);
    try {
      await deleteAdminClientNote(noteId, sessionToken);
      setConfirmDeleteNoteId(null);
      toast.success('Anotação excluída.');
      await refreshSelectedDossier();
    } catch (err) {
      const msg = translateSupabaseError(err, 'Não foi possível excluir a anotação.');
      setDetailError(msg);
      toast.error(msg);
    }
  };

  const handleDeleteHistoryItem = async (appointmentId: string) => {
    if (deletingHistoryId) return;
    setDeletingHistoryId(appointmentId);
    setDetailError(null);
    try {
      await deleteAdminClientHistoryItemRpc(appointmentId, {
        reason: 'Exclusão de histórico na Ficha da Cliente pelo administrador',
        removeFinancialEntry: deleteHistoryFinancial,
        sessionToken,
      });
      setFastHistoryItems((prev) =>
        prev ? prev.filter((item) => item.id !== appointmentId) : prev,
      );
      setDetail((prev) =>
        prev
          ? {
              ...prev,
              appointments: prev.appointments.filter(
                (apt) => apt.id !== appointmentId,
              ),
              payments: deleteHistoryFinancial
                ? prev.payments.filter(
                    (pay) => pay.appointmentId !== appointmentId,
                  )
                : prev.payments,
            }
          : prev,
      );
      setConfirmDeleteHistoryId(null);
      setDeleteHistoryFinancial(true);
      toast.success('Histórico excluído com sucesso.');
      void refreshSelectedDossier();
    } catch (err) {
      const msg = translateSupabaseError(
        err,
        'Não foi possível excluir o atendimento do histórico.',
      );
      setDetailError(msg);
      toast.error(msg);
    } finally {
      setDeletingHistoryId(null);
    }
  };

  const patchClientModerationLocal = (
    clientId: string,
    patch: Partial<CrmClientSummary>,
  ) => {
    setCrmPayload((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        clients: prev.clients.map((item) =>
          item.id === clientId ? { ...item, ...patch } : item,
        ),
      };
    });
    setSelectedClient((prev) =>
      prev && prev.id === clientId ? { ...prev, ...patch } : prev,
    );
    setDetail((prev) =>
      prev && prev.client.id === clientId
        ? {
            ...prev,
            client: {
              ...prev.client,
              accountStatus: patch.accountStatus ?? prev.client.accountStatus,
              blockedUntil:
                patch.blockedUntil !== undefined
                  ? patch.blockedUntil
                  : prev.client.blockedUntil,
              blockedClauseCode:
                patch.blockedClauseCode !== undefined
                  ? patch.blockedClauseCode
                  : prev.client.blockedClauseCode,
              blockedReasonNote:
                patch.blockedReasonNote !== undefined
                  ? patch.blockedReasonNote
                  : prev.client.blockedReasonNote,
            },
          }
        : prev,
    );
  };

  const handleBlockClientSubmit = async () => {
    if (!selectedClient) return;
    let resolvedBlockedUntil: string | null = null;
    if (blockType === 'temporary') {
      if (blockDurationMode === 'date') {
        resolvedBlockedUntil = computeTemporaryBlockUntilIso({
          mode: 'date',
          untilDateIso: blockUntilDate,
        });
        if (!resolvedBlockedUntil) {
          toast.error('Selecione uma data válida para o bloqueio temporário.');
          return;
        }
      } else {
        resolvedBlockedUntil = computeTemporaryBlockUntilIso({
          mode: 'days',
          days: blockDays,
        });
      }
    }

    setModerationBusy(true);
    setDetailError(null);
    try {
      const res = await blockClientAccount(
        {
          clientId: selectedClient.id,
          blockType,
          days: blockType === 'temporary' && blockDurationMode === 'days' ? blockDays : null,
          blockedUntilIso: resolvedBlockedUntil,
          violatedClauseCode: blockClauseCode || null,
          adminNote: blockReasonNote.trim() || null,
          cancelFutureAppointments:
            activeFutureAppointmentsCount > 0 ? blockCancelFutureAppointments : false,
        },
        sessionToken,
      );
      patchClientModerationLocal(selectedClient.id, {
        accountStatus: res.accountStatus,
        blockedUntil: res.blockedUntil ?? resolvedBlockedUntil,
        blockedClauseCode: res.clauseCode || blockClauseCode || null,
        blockedReasonNote: blockReasonNote.trim() || null,
        blockedAt: new Date().toISOString(),
      });
      toast.success('Cliente bloqueada com sucesso.');
      void refreshSelectedDossier();
    } catch (err) {
      const msg = translateSupabaseError(err, 'Não foi possível bloquear a conta.');
      setDetailError(msg);
      toast.error(msg);
    } finally {
      setModerationBusy(false);
    }
  };

  const handleUnblockClient = async () => {
    if (!selectedClient) return;
    setModerationBusy(true);
    setDetailError(null);
    try {
      await unblockClientAccount({ clientId: selectedClient.id }, sessionToken);
      patchClientModerationLocal(selectedClient.id, {
        accountStatus: 'active',
        blockedUntil: null,
        blockedClauseCode: null,
        blockedReasonNote: null,
        blockedAt: null,
      });
      setBlockReasonNote('');
      toast.success('Cliente desbloqueada com sucesso.');
      void refreshSelectedDossier();
    } catch (err) {
      const msg = translateSupabaseError(err, 'Não foi possível desbloquear a conta.');
      setDetailError(msg);
      toast.error(msg);
    } finally {
      setModerationBusy(false);
    }
  };

  const handleBanAndEraseClient = async () => {
    if (!selectedClient) return;
    if (!banConfirmChecked) return;
    setModerationBusy(true);
    setDetailError(null);
    const targetId = selectedClient.id;
    try {
      const banResult = await banAndEraseClientAccount(
        {
          clientId: targetId,
          violatedClauseCode: banClauseCode || null,
          adminNote: banReasonNote.trim() || null,
        },
        sessionToken,
      );
      patchClientModerationLocal(targetId, {
        accountStatus: 'banned',
        blockedUntil: null,
        blockedClauseCode: banResult.clauseCode || banClauseCode || null,
        blockedReasonNote: banReasonNote.trim() || null,
        blockedAt: new Date().toISOString(),
      });
      setBanModalStep(0);
      setSelectedClient(null);
      setDetail(null);
      toast.success(
        'Cliente banida definitivamente e histórico preservado em Arquivos.',
      );
      void loadCrm(true);
    } catch (err) {
      const msg = translateSupabaseError(
        err,
        'Não foi possível banir definitivamente esta conta.',
      );
      setDetailError(msg);
      toast.error(msg);
    } finally {
      setModerationBusy(false);
    }
  };

  const telHref = selectedClient ? buildTelHref(selectedClient.phone) : null;

  if (loading && !crmPayload) {
    return (
      <SmartScreenGate
        isInitialLoading={true}
        skeleton={<ClientsCrmSkeleton />}
      >
        {null}
      </SmartScreenGate>
    );
  }

  if (showClientFlows) {
    return (
      <AdminClientFlowsPage onBack={() => setShowClientFlows(false)} />
    );
  }

  return (
    <div
      data-testid="admin-crm-view"
      className="flex h-full min-h-0 w-full flex-col gap-2.5 overflow-hidden px-3 py-2.5 lg:gap-3 lg:px-5 lg:py-3.5"
    >
      {/* Barra superior fixa: Título + Ações executivas + Busca Preditiva */}
      <header className="flex shrink-0 flex-col gap-2">
        <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
          <div className="w-full min-w-0 lg:w-auto">
            <h1 className="truncate font-display text-lg font-semibold leading-tight text-mq-white lg:text-xl">
              Clientes
            </h1>
          </div>

          <div className="flex w-full shrink-0 flex-nowrap items-center gap-1.5 lg:w-auto lg:justify-end lg:gap-2">
            <button
              type="button"
              data-testid="crm-open-client-flows-btn"
              onClick={() => setShowClientFlows(true)}
              className="inline-flex h-10 min-w-0 flex-1 items-center justify-center gap-1 rounded-xl border border-[#D4AF55]/55 bg-[#2A2A2A] px-2 text-[11px] font-semibold text-[#D4AF55] transition-colors hover:bg-[#D4AF55] hover:text-[#1C1C1C] whitespace-nowrap sm:px-2.5 sm:text-xs lg:h-[38px] lg:flex-none lg:shrink-0 lg:gap-1.5 lg:rounded-lg lg:px-3"
            >
              <Workflow size={14} className="shrink-0" aria-hidden="true" />
              <span className="truncate">Fluxo de Clientes</span>
            </button>

            <button
              type="button"
              data-testid="crm-export-pdf-btn"
              onClick={() => {
                const filterLabel =
                  statusFilter === 'active'
                    ? 'Clientes ativas (últimos 30 dias)'
                    : statusFilter === 'inactive'
                      ? 'Clientes inativas'
                      : statusFilter === 'blocked'
                        ? 'Clientes bloqueadas'
                        : statusFilter === 'banned'
                          ? 'Clientes banidas'
                          : statusFilter === 'prereg'
                            ? 'Pré-cadastros pendentes'
                            : 'Base completa de clientes';
                const spec = buildCrmDirectoryPdfSpec(
                  filteredClients,
                  filteredPreRegistered,
                  filterLabel,
                );
                const result = downloadStudioPdf(spec);
                toast.success(`Relatório de clientes emitido em PDF (${result.filename}).`);
              }}
              disabled={loading}
              aria-label="Exportar relatório de clientes em PDF"
              className="inline-flex h-10 shrink-0 items-center justify-center gap-1 rounded-xl border border-mq-gold/55 bg-mq-charcoal px-2.5 text-[11px] font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black disabled:opacity-50 whitespace-nowrap sm:text-xs lg:h-[38px] lg:gap-1.5 lg:rounded-lg lg:px-3"
            >
              <FileText size={14} className="shrink-0" aria-hidden="true" />
              <span>{isDesktop ? 'Exportar PDF' : 'PDF'}</span>
            </button>

            <button
              type="button"
              data-testid="crm-open-prereg-btn"
              onClick={() => setPreRegModalOpen(true)}
              className="inline-flex h-10 min-w-0 flex-1 items-center justify-center gap-1 rounded-xl bg-mq-gold px-2 text-[11px] font-semibold text-mq-black transition-opacity hover:opacity-90 whitespace-nowrap sm:px-2.5 sm:text-xs lg:h-[38px] lg:flex-none lg:shrink-0 lg:gap-1.5 lg:rounded-lg lg:px-3.5"
            >
              <UserPlus size={14} className="shrink-0" aria-hidden="true" />
              <span className="truncate">Pré-cadastro</span>
            </button>

            <button
              type="button"
              onClick={() => {
                void loadCrm(true);
              }}
              disabled={refreshing}
              aria-label="Atualizar clientes"
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center gap-1.5 rounded-xl border border-mq-border bg-mq-charcoal text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold/60 hover:text-mq-gold disabled:opacity-50 lg:h-[38px] lg:w-auto lg:rounded-lg lg:px-3"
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

        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search
              size={15}
              className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-mq-muted"
              aria-hidden="true"
            />
            <input
              type="search"
              data-testid="crm-search-input"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
              }}
              placeholder="Buscar por nome, CPF, telefone ou canal..."
              className="h-10 w-full rounded-lg border border-mq-border bg-mq-charcoal pr-3 pl-9 text-xs text-mq-white placeholder:text-mq-muted/70 focus:border-mq-gold focus:outline-none"
            />
          </div>

          <div className="grid shrink-0 grid-cols-3 gap-1 rounded-lg border border-mq-border bg-mq-charcoal p-1 sm:grid-cols-6">
            <button
              type="button"
              onClick={() => setStatusFilter('all')}
              className={`min-h-[34px] rounded-md px-2 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                statusFilter === 'all'
                  ? 'bg-mq-gold text-mq-black'
                  : 'text-mq-muted hover:text-mq-white'
              }`}
            >
              Todas ({partitionedClients.nonBanned.length})
            </button>
            <button
              type="button"
              onClick={() => setStatusFilter('active')}
              className={`min-h-[34px] rounded-md px-2 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                statusFilter === 'active'
                  ? 'bg-mq-gold text-mq-black'
                  : 'text-mq-muted hover:text-mq-white'
              }`}
            >
              Ativas ({activeCount})
            </button>
            <button
              type="button"
              onClick={() => setStatusFilter('inactive')}
              className={`min-h-[34px] rounded-md px-2 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                statusFilter === 'inactive'
                  ? 'bg-mq-gold text-mq-black'
                  : 'text-mq-muted hover:text-mq-white'
              }`}
            >
              Inativas ({inactiveCount})
            </button>
            <button
              type="button"
              data-testid="crm-filter-blocked-btn"
              onClick={() => setStatusFilter('blocked')}
              className={`min-h-[34px] rounded-md px-2 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                statusFilter === 'blocked'
                  ? 'bg-amber-400 text-mq-black'
                  : 'text-mq-muted hover:text-amber-300'
              }`}
            >
              Bloq. ({blockedCount})
            </button>
            <button
              type="button"
              data-testid="crm-filter-banned-btn"
              onClick={() => setStatusFilter('banned')}
              className={`min-h-[34px] rounded-md px-2 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                statusFilter === 'banned'
                  ? 'bg-red-500 text-white'
                  : 'text-mq-muted hover:text-red-300'
              }`}
            >
              Banidas ({bannedCount})
            </button>
            <button
              type="button"
              data-testid="crm-filter-prereg-btn"
              onClick={() => setStatusFilter('prereg')}
              className={`min-h-[34px] rounded-md px-2 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                statusFilter === 'prereg'
                  ? 'bg-mq-gold text-mq-black'
                  : 'text-mq-muted hover:text-mq-white'
              }`}
            >
              Pré-cad. ({pendingPreRegistered.length})
            </button>
          </div>
        </div>

        {/* Filtro rápido por status de acesso ao portal */}
        {statusFilter !== 'prereg' && (
          <div
            data-testid="crm-portal-access-filter"
            className="flex flex-wrap items-center gap-1.5"
          >
            <span className="text-[11px] font-medium text-mq-muted">
              Acesso ao portal:
            </span>
            {(
              [
                {
                  id: 'all' as const,
                  label: `Todos (${portalAccessCounts.total})`,
                },
                {
                  id: 'active' as const,
                  label: `Ativos (${portalAccessCounts.active})`,
                },
                {
                  id: 'inactive' as const,
                  label: `Inativos (${portalAccessCounts.inactive})`,
                },
                {
                  id: 'never_accessed' as const,
                  label: `Nunca acessaram (${portalAccessCounts.neverAccessed})`,
                },
              ]
            ).map((opt) => {
              const selected = portalAccessFilter === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  data-testid={`crm-portal-filter-${opt.id}`}
                  onClick={() => setPortalAccessFilter(opt.id)}
                  className={`min-h-[30px] rounded-lg border px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                    selected
                      ? 'border-mq-gold bg-mq-gold/20 text-mq-gold'
                      : 'border-mq-border bg-mq-charcoal text-mq-muted hover:border-mq-gold/40 hover:text-mq-white'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        )}
      </header>

      {errorMsg && (
        <div
          role="alert"
          className="shrink-0 rounded-lg border border-red-400/50 bg-red-950/40 px-3 py-2 text-xs text-red-200"
        >
          {errorMsg}
        </div>
      )}

      {/* Lista de Clientes com scroll interno isolado */}
      <section
        aria-label="Lista de clientes"
        className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-mq-border bg-mq-charcoal"
      >
        <div className="mq-scroll-isolated flex min-h-0 flex-1 flex-col gap-2 p-2.5 lg:p-3">
          {loading ? (
            <div className="flex flex-1 items-center justify-center text-xs text-mq-muted">
              Carregando clientes do estúdio...
            </div>
          ) : statusFilter === 'prereg' ? (
            filteredPreRegistered.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center">
                <UserPlus size={20} className="text-mq-muted" aria-hidden="true" />
                <p className="text-xs text-mq-muted">
                  Nenhum pré-cadastro aguardando ativação.
                </p>
                <button
                  type="button"
                  onClick={() => setPreRegModalOpen(true)}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-mq-gold px-3.5 text-xs font-semibold text-mq-black"
                >
                  <UserPlus size={13} aria-hidden="true" />
                  <span>Pré-cadastro</span>
                </button>
              </div>
            ) : (
              filteredPreRegistered.map((pre) => (
                <div
                  key={pre.id}
                  data-testid={`crm-prereg-row-${pre.id}`}
                  className="flex shrink-0 items-center justify-between gap-3 rounded-lg border border-mq-border bg-mq-black px-3 py-2.5 transition-colors hover:border-mq-gold/45"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="truncate text-xs font-semibold text-mq-white sm:text-sm">
                        {pre.firstName}
                      </p>
                      {pre.preClientCode && (
                        <span
                          data-testid={`crm-prereg-code-${pre.id}`}
                          className="shrink-0 rounded border border-mq-gold/45 bg-mq-gold/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-mq-gold"
                        >
                          {pre.preClientCode}
                        </span>
                      )}
                      <ContactChannelBadge channel={pre.contactChannel} />
                    </div>
                    <p className="mt-1 truncate font-mono text-[11px] text-mq-muted">
                      {pre.contactChannel === 'instagram'
                        ? 'Telefone será informado ao concluir cadastro pelo link único'
                        : pre.phone ?? 'Sem telefone'}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setPreRegModalOpen(true)}
                      className="inline-flex min-h-[36px] shrink-0 items-center rounded-lg border border-mq-gold/55 bg-mq-charcoal px-3 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black whitespace-nowrap"
                    >
                      Gerenciar
                    </button>
                    <button
                      type="button"
                      data-testid={`crm-prereg-delete-btn-${pre.id}`}
                      onClick={() => setDeletePreRegTarget(pre)}
                      aria-label={`Excluir pré-cadastro de ${pre.firstName}`}
                      className="inline-flex min-h-[36px] shrink-0 items-center gap-1 rounded-lg border border-red-400/45 bg-red-950/35 px-2.5 text-xs font-semibold text-red-200 transition-colors hover:bg-red-600 hover:text-white whitespace-nowrap"
                    >
                      <Trash2 size={13} aria-hidden="true" />
                      <span>Excluir</span>
                    </button>
                  </div>
                </div>
              ))
            )
          ) : filteredClients.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-1.5 text-center">
              <Search size={20} className="text-mq-muted" aria-hidden="true" />
              <p className="text-xs text-mq-muted">
                Nenhuma cliente encontrada para os filtros aplicados.
              </p>
            </div>
          ) : (
            filteredClients.map((client) => {
              const isActive = client.activityStatus === 'active';
              const isBanned = isClientBannedStatus(client.accountStatus);
              const isBlocked = isClientBlockedStatus(client.accountStatus);
              return (
                <div
                  key={client.id}
                  data-testid={`crm-client-row-${client.id}`}
                  className="flex shrink-0 items-center justify-between gap-3 rounded-lg border border-mq-border bg-mq-black px-3 py-2.5 transition-colors hover:border-mq-gold/45"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="truncate text-xs font-semibold text-mq-white sm:text-sm">
                        {client.fullName}
                      </p>
                      {isBanned ? (
                        <span
                          data-testid={`crm-status-${client.id}`}
                          className="inline-flex shrink-0 items-center gap-1 rounded border border-red-500/60 bg-red-950/65 px-1.5 py-0.5 text-[10px] font-semibold text-red-200"
                        >
                          <ShieldOff size={11} aria-hidden="true" />
                          <span>Banida</span>
                        </span>
                      ) : isBlocked ? (
                        <span
                          data-testid={`crm-status-${client.id}`}
                          className="inline-flex shrink-0 items-center gap-1 rounded border border-red-400/50 bg-red-950/45 px-1.5 py-0.5 text-[10px] font-semibold text-red-200"
                        >
                          <ShieldOff size={11} aria-hidden="true" />
                          <span>
                            {client.accountStatus === 'blocked_temporary'
                              ? 'Bloqueada (Temp.)'
                              : 'Bloqueada'}
                          </span>
                        </span>
                      ) : (
                        <span
                          data-testid={`crm-status-${client.id}`}
                          className={`inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                            isActive
                              ? 'border-emerald-500/45 bg-emerald-950/40 text-emerald-300'
                              : 'border-amber-500/35 bg-amber-950/30 text-amber-200'
                          }`}
                        >
                          {isActive ? (
                            <UserCheck size={11} aria-hidden="true" />
                          ) : (
                            <UserX size={11} aria-hidden="true" />
                          )}
                          <span>{isActive ? 'Cliente Ativa' : 'Inativa'}</span>
                        </span>
                      )}
                    </div>

                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-mq-muted">
                      <span className="font-mono tabular-nums">
                        {formatMaskedPhone(client.phone)}
                      </span>
                      <span className="hidden font-mono tabular-nums sm:inline">
                        CPF: {formatMaskedCpf(client.cpf)}
                      </span>
                      <span>
                        Última visita:{' '}
                        <strong className="font-medium text-mq-white/90">
                          {client.lastVisitDate
                            ? formatDateBR(client.lastVisitDate)
                            : 'Sem visitas'}
                        </strong>
                      </span>
                      <span className="font-mono text-mq-gold tabular-nums">
                        Gasto: {formatPriceBRL(client.totalSpent)}
                      </span>
                    </div>

                    {(() => {
                      const portalVisit = resolvePortalVisitPresentation({
                        lastPortalVisitAt: client.lastPortalVisitAt,
                        portalVisitsCount: client.portalVisitsCount,
                        daysSinceLastVisit: client.daysSinceLastVisit,
                        inactivityStatus: client.inactivityStatus,
                      });
                      const badgeToneClasses =
                        portalVisit.tone === 'emerald'
                          ? 'border-emerald-500/45 bg-emerald-950/45 text-emerald-300'
                          : portalVisit.tone === 'amber'
                            ? 'border-amber-500/45 bg-amber-950/40 text-amber-200'
                            : portalVisit.tone === 'red'
                              ? 'border-red-400/45 bg-red-950/45 text-red-200'
                              : 'border-white/15 bg-white/5 text-mq-muted';
                      return (
                        <div
                          data-testid={`crm-portal-visit-${client.id}`}
                          className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-mq-muted"
                        >
                          <span
                            data-testid={`crm-portal-badge-${client.id}`}
                            className={`inline-flex shrink-0 items-center rounded border px-1.5 py-0.5 text-[10px] font-semibold ${badgeToneClasses}`}
                          >
                            {portalVisit.badgeLabel}
                          </span>
                          <span className="tabular-nums">
                            Portal:{' '}
                            <strong className="font-medium text-mq-white/90">
                              {portalVisit.status === 'never_accessed'
                                ? 'Nunca acessou o portal'
                                : `${portalVisit.formattedDateTime} (${portalVisit.relativeLabel})`}
                            </strong>
                          </span>
                          <span className="font-mono text-[10px] text-mq-muted tabular-nums">
                            {portalVisit.visitsCountLabel}
                          </span>
                        </div>
                      );
                    })()}
                  </div>

                  <button
                    type="button"
                    data-testid={`crm-open-dossier-${client.id}`}
                    onClick={() => {
                      void openDossier(client);
                    }}
                    className="inline-flex min-h-[38px] shrink-0 items-center rounded-lg border border-mq-gold/55 bg-mq-charcoal px-3 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black whitespace-nowrap"
                  >
                    Abrir Ficha
                  </button>
                </div>
              );
            })
          )}
        </div>
      </section>

      {/* Gaveta Lateral (Drawer) com Ficha Individual em 4 Abas */}
      {selectedClient && (
        <div
          data-testid="crm-dossier-drawer"
          role="dialog"
          aria-modal="true"
          aria-labelledby="crm-dossier-title"
          className="fixed inset-0 z-50 flex justify-end bg-black/80"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSelectedClient(null);
          }}
        >
          <aside
            className={`flex h-dvh w-full flex-col overflow-hidden bg-mq-charcoal shadow-2xl ${
              isDesktop ? 'max-w-2xl border-l border-mq-gold/50' : ''
            }`}
          >
            {/* Cabeçalho fixo do Dossiê */}
            <header className="flex shrink-0 items-center justify-between gap-3 border-b border-mq-border bg-mq-black px-4 py-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2
                    id="crm-dossier-title"
                    className="truncate text-base font-semibold text-mq-white"
                  >
                    {selectedClient.fullName}
                  </h2>
                  <span
                    className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                      selectedClient.activityStatus === 'active'
                        ? 'border-emerald-500/45 bg-emerald-950/40 text-emerald-300'
                        : 'border-amber-500/35 bg-amber-950/30 text-amber-200'
                    }`}
                  >
                    {selectedClient.activityStatus === 'active'
                      ? 'Cliente Ativa'
                      : 'Inativa'}
                  </span>
                </div>
                <p className="mt-0.5 truncate text-[11px] text-mq-muted">
                  {selectedClient.email}
                </p>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  data-testid="crm-dossier-pdf-btn"
                  onClick={() => {
                    const spec = buildCrmClientDossierPdfSpec(
                      selectedClient,
                      detail,
                    );
                    const result = downloadStudioPdf(spec);
                    toast.success(`Ficha da cliente emitida em PDF (${result.filename}).`);
                  }}
                  aria-label="Baixar ficha da cliente em PDF"
                  className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg border border-mq-gold/55 bg-mq-charcoal px-2.5 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black whitespace-nowrap"
                >
                  <FileText size={14} aria-hidden="true" />
                  <span>Ficha PDF</span>
                </button>

                <button
                  type="button"
                  data-testid="crm-close-dossier-btn"
                  onClick={() => setSelectedClient(null)}
                  aria-label="Fechar ficha da cliente"
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted hover:border-mq-gold/60 hover:text-mq-white"
                >
                  <X size={17} aria-hidden="true" />
                </button>
              </div>
            </header>

            {/* Alerta permanente de alergia/sensibilidade quando registrado na Ficha Técnica */}
            {(technicalDraft.allergiesSensitivities.trim() ||
              technicalSheet?.allergiesSensitivities.trim()) && (
              <div
                data-testid="crm-drawer-allergy-alert"
                role="alert"
                className="flex shrink-0 items-start gap-2 border-b border-amber-400/50 bg-amber-950/50 px-4 py-2 text-xs text-amber-100"
              >
                <AlertTriangle
                  size={15}
                  className="mt-0.5 shrink-0 text-amber-300"
                  aria-hidden="true"
                />
                <div className="min-w-0">
                  <span className="font-semibold text-amber-200">
                    Alerta de Alergia / Sensibilidade:{' '}
                  </span>
                  <span>
                    {technicalDraft.allergiesSensitivities.trim() ||
                      technicalSheet?.allergiesSensitivities.trim()}
                  </span>
                </div>
              </div>
            )}

            {/* 6 Abas fixas da Ficha */}
            <nav
              aria-label="Abas da ficha da cliente"
              className="grid shrink-0 grid-cols-3 gap-1 border-b border-mq-border bg-mq-black/70 p-1.5 sm:grid-cols-6"
            >
              {(
                [
                  { id: 'dados', label: 'Dados' },
                  { id: 'ficha_tecnica', label: 'Ficha Técnica' },
                  { id: 'historico', label: 'Histórico' },
                  { id: 'anotacoes', label: 'Anotações' },
                  { id: 'contato', label: 'Contato' },
                  { id: 'seguranca', label: 'Segurança' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  data-testid={`crm-tab-${tab.id}`}
                  onClick={() => setDossierTab(tab.id)}
                  className={`min-h-[36px] rounded-md px-1 text-[11px] font-semibold transition-colors whitespace-nowrap sm:text-xs ${
                    dossierTab === tab.id
                      ? tab.id === 'seguranca'
                        ? 'bg-red-500/90 text-white'
                        : 'bg-mq-gold text-mq-black'
                      : tab.id === 'seguranca'
                        ? 'text-red-300 hover:bg-red-950/40'
                        : 'text-mq-muted hover:bg-mq-charcoal hover:text-mq-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </nav>

            {/* Conteúdo da Aba */}
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-4">
              {detailError && (
                <div
                  role="alert"
                  className="mb-3 flex items-center gap-2 rounded-lg border border-red-400/50 bg-red-950/40 px-3 py-2 text-xs text-red-200"
                >
                  <AlertCircle size={14} className="shrink-0" />
                  <span>{detailError}</span>
                </div>
              )}

              {detailLoading ? (
                <div className="flex flex-1 items-center justify-center text-xs text-mq-muted">
                  Carregando ficha completa...
                </div>
              ) : dossierTab === 'dados' ? (
                /* ABA 1: DADOS CADASTRAIS + TOTAL GASTO ACUMULADO + FIDELIDADE E REATIVAÇÃO */
                <div className="mq-scroll-isolated flex min-h-0 flex-1 flex-col gap-3 pr-0.5">
                  <div className="grid grid-cols-2 gap-2.5">
                    <div className="rounded-lg border border-mq-gold/45 bg-mq-black p-3">
                      <p className="text-[11px] text-mq-muted">
                        Total gasto acumulado
                      </p>
                      <p className="mt-1 font-mono text-lg font-semibold text-mq-gold tabular-nums">
                        {formatPriceBRL(selectedClient.totalSpent)}
                      </p>
                    </div>
                    <div className="rounded-lg border border-mq-border bg-mq-black p-3">
                      <p className="text-[11px] text-mq-muted">
                        Saldo pendente
                      </p>
                      <p
                        className={`mt-1 font-mono text-lg font-semibold tabular-nums ${
                          selectedClient.totalPending > 0
                            ? 'text-amber-300'
                            : 'text-emerald-400'
                        }`}
                      >
                        {formatPriceBRL(selectedClient.totalPending)}
                      </p>
                    </div>
                  </div>

                  <div className="space-y-2 rounded-lg border border-mq-border bg-mq-black p-3.5 text-xs">
                    <div className="flex justify-between gap-2 border-b border-mq-border/60 pb-2">
                      <span className="text-mq-muted">Nome completo</span>
                      <span className="font-semibold text-mq-white">
                        {selectedClient.fullName}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2 border-b border-mq-border/60 pb-2">
                      <span className="text-mq-muted">CPF</span>
                      <span className="font-mono text-mq-white tabular-nums">
                        {formatMaskedCpf(selectedClient.cpf)}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2 border-b border-mq-border/60 pb-2">
                      <span className="text-mq-muted">Telefone / WhatsApp</span>
                      <span className="font-mono text-mq-white tabular-nums">
                        {formatMaskedPhone(selectedClient.phone)}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2 border-b border-mq-border/60 pb-2">
                      <span className="text-mq-muted">E-mail</span>
                      <span className="truncate text-mq-white">
                        {selectedClient.email}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2 border-b border-mq-border/60 pb-2">
                      <span className="text-mq-muted">Comunicação</span>
                      <span className="inline-flex items-center gap-1.5 font-medium text-mq-gold">
                        <Mail size={13} aria-hidden="true" />
                        <span>Gmail e Push Inteligente</span>
                      </span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="text-mq-muted">Atendimentos</span>
                      <span className="font-mono text-mq-white tabular-nums">
                        {selectedClient.completedAppointments} concluídos ·{' '}
                        {selectedClient.cancelledAppointments} cancelamentos
                      </span>
                    </div>
                  </div>

                  {/* Telemetria de Visitas e Último Acesso ao Portal */}
                  {(() => {
                    const drawerVisit = resolvePortalVisitPresentation({
                      lastPortalVisitAt: selectedClient.lastPortalVisitAt,
                      portalVisitsCount: selectedClient.portalVisitsCount,
                      daysSinceLastVisit: selectedClient.daysSinceLastVisit,
                      inactivityStatus: selectedClient.inactivityStatus,
                    });
                    const toneClasses =
                      drawerVisit.tone === 'emerald'
                        ? 'border-emerald-500/45 bg-emerald-950/45 text-emerald-300'
                        : drawerVisit.tone === 'amber'
                          ? 'border-amber-500/45 bg-amber-950/40 text-amber-200'
                          : drawerVisit.tone === 'red'
                            ? 'border-red-400/45 bg-red-950/45 text-red-200'
                            : 'border-white/15 bg-white/5 text-mq-muted';
                    return (
                      <div
                        data-testid="crm-drawer-portal-visits"
                        className="space-y-2 rounded-lg border border-mq-border bg-mq-black p-3.5 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2 border-b border-mq-border/60 pb-2">
                          <span className="font-semibold text-mq-white">
                            Visitas ao Portal do Cliente
                          </span>
                          <span
                            className={`inline-flex shrink-0 items-center rounded border px-2 py-0.5 text-[10px] font-semibold ${toneClasses}`}
                          >
                            {drawerVisit.badgeLabel}
                          </span>
                        </div>
                        <div className="flex justify-between gap-2 border-b border-mq-border/60 pb-2">
                          <span className="text-mq-muted">Último acesso</span>
                          <span className="text-right font-medium text-mq-white tabular-nums">
                            {drawerVisit.status === 'never_accessed'
                              ? 'Nunca acessou o portal'
                              : `${drawerVisit.formattedDateTime} · ${drawerVisit.relativeLabel}`}
                          </span>
                        </div>
                        <div className="flex justify-between gap-2">
                          <span className="text-mq-muted">Total de acessos</span>
                          <span className="font-mono text-mq-white tabular-nums">
                            {drawerVisit.visitsCountLabel}
                            {selectedClient.lastVisitDevice
                              ? ` · ${selectedClient.lastVisitDevice === 'mobile' ? 'Celular' : 'Computador'}`
                              : ''}
                          </span>
                        </div>
                      </div>
                    );
                  })()}

                  {/* Ações de Fidelidade e Reativação via Robô Gmail e Push */}
                  <div className="space-y-3 rounded-xl border border-mq-gold/40 bg-mq-black p-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-mq-gold">
                        <Award size={14} aria-hidden="true" />
                        <span>Fidelidade e Reativação</span>
                      </div>
                      <span className="font-mono text-[10px] text-mq-muted">
                        Inatividade: {inactivityThresholdDays} dias
                      </span>
                    </div>

                    {/* Resgatar Prêmio Fidelidade */}
                    <div className="space-y-2 rounded-lg border border-mq-border bg-mq-charcoal/60 p-2.5">
                      <p className="text-[11px] font-semibold text-mq-white">
                        Resgatar Prêmio Fidelidade
                      </p>
                      <div className="flex flex-col gap-2 sm:flex-row">
                        <input
                          type="text"
                          value={loyaltyRedeemNote}
                          onChange={(e) => setLoyaltyRedeemNote(e.target.value)}
                          placeholder="Observação do resgate (opcional)"
                          className="h-9 flex-1 rounded-lg border border-mq-border bg-mq-black px-2.5 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                        />
                        <button
                          type="button"
                          data-testid="crm-redeem-loyalty-btn"
                          disabled={loyaltyRedeemBusy}
                          onClick={async () => {
                            setLoyaltyRedeemBusy(true);
                            setDetailError(null);
                            try {
                              await redeemAdminClientLoyaltyReward(
                                selectedClient.id,
                                loyaltyRedeemNote.trim() || undefined,
                              );
                              setLoyaltyRedeemNote('');
                              toast.success(
                                'Prêmio fidelidade resgatado e confirmação enviada via Robô Gmail e Push.',
                              );
                            } catch (err) {
                              const msg =
                                err instanceof Error
                                  ? err.message
                                  : 'Não foi possível resgatar o prêmio desta cliente.';
                              setDetailError(msg);
                              toast.error(msg);
                            } finally {
                              setLoyaltyRedeemBusy(false);
                            }
                          }}
                          className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-mq-gold/60 bg-mq-gold/15 px-3 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black disabled:opacity-50"
                        >
                          {loyaltyRedeemBusy ? (
                            <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                          ) : (
                            <Gift size={13} aria-hidden="true" />
                          )}
                          <span>Resgatar Prêmio</span>
                        </button>
                      </div>
                    </div>

                    {/* Enviar Reativação (Gmail e Push) */}
                    <div className="space-y-2 rounded-lg border border-mq-border bg-mq-charcoal/60 p-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-mq-white">
                          <HeartHandshake
                            size={13}
                            className="text-mq-gold"
                            aria-hidden="true"
                          />
                          <span>Enviar Reativação (Gmail e Push)</span>
                        </div>
                        <button
                          type="button"
                          data-testid="crm-toggle-reactivation-btn"
                          onClick={() => setReactivationOpen((prev) => !prev)}
                          className="text-[11px] font-semibold text-mq-gold hover:underline"
                        >
                          {reactivationOpen ? 'Fechar' : 'Preparar envio'}
                        </button>
                      </div>

                      {reactivationOpen && (
                        <div className="space-y-2 pt-1">
                          <input
                            type="text"
                            data-testid="crm-reactivation-subject"
                            value={reactivationSubject}
                            onChange={(e) => setReactivationSubject(e.target.value)}
                            placeholder="Assunto do e-mail e título do Push"
                            className="h-9 w-full rounded-lg border border-mq-border bg-mq-black px-2.5 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                          />
                          <textarea
                            rows={3}
                            data-testid="crm-reactivation-message"
                            value={reactivationMessage}
                            onChange={(e) => setReactivationMessage(e.target.value)}
                            placeholder="Mensagem personalizada de retorno ao estúdio..."
                            className="w-full rounded-lg border border-mq-border bg-mq-black px-2.5 py-2 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                          />
                          <div className="flex justify-end">
                            <button
                              type="button"
                              data-testid="crm-send-reactivation-btn"
                              disabled={
                                reactivationBusy ||
                                !reactivationSubject.trim() ||
                                !reactivationMessage.trim()
                              }
                              onClick={async () => {
                                setReactivationBusy(true);
                                setDetailError(null);
                                try {
                                  await sendAdminClientReactivation({
                                    clientId: selectedClient.id,
                                    customSubject: reactivationSubject.trim(),
                                    customMessage: reactivationMessage.trim(),
                                  });
                                  setReactivationOpen(false);
                                  toast.success(
                                    'Convite de reativação enviado via Robô Gmail e Push!',
                                  );
                                } catch (err) {
                                  const msg =
                                    err instanceof Error
                                      ? err.message
                                      : 'Não foi possível enviar a reativação.';
                                  setDetailError(msg);
                                  toast.error(msg);
                                } finally {
                                  setReactivationBusy(false);
                                }
                              }}
                              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-mq-gold px-3.5 text-xs font-bold text-mq-black hover:opacity-90 disabled:opacity-50"
                            >
                              {reactivationBusy ? (
                                <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                              ) : (
                                <Send size={13} aria-hidden="true" />
                              )}
                              <span>Disparar Reativação</span>
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              ) : dossierTab === 'ficha_tecnica' ? (
                /* ABA 2: FICHA TÉCNICA PROFISSIONAL (RESTRITA À EQUIPE) */
                <form
                  data-testid="crm-technical-sheet-panel"
                  onSubmit={(e) => {
                    void handleSaveTechnicalSheet(e);
                  }}
                  className="mq-scroll-isolated flex min-h-0 flex-1 flex-col gap-3 pr-0.5"
                >
                  <div className="flex items-start justify-between gap-2 rounded-xl border border-mq-gold/40 bg-mq-black px-3.5 py-2.5">
                    <div className="flex items-start gap-2">
                      <ClipboardList
                        size={16}
                        className="mt-0.5 shrink-0 text-mq-gold"
                        aria-hidden="true"
                      />
                      <div>
                        <h3 className="text-xs font-semibold text-mq-white">
                          Ficha Técnica de Atendimento
                        </h3>
                        <p className="text-[11px] text-mq-muted">
                          Registro exclusivo da equipe técnica. Alergias preenchidas exibem alerta automático na Agenda.
                        </p>
                      </div>
                    </div>
                  </div>

                  {/* Formato preferido com atalhos rápidos + campo livre */}
                  <div className="space-y-1.5 rounded-xl border border-mq-border bg-mq-black p-3">
                    <label
                      htmlFor="crm-tech-shape"
                      className="block text-[11px] font-semibold text-mq-white"
                    >
                      Formato preferido
                    </label>
                    <div className="flex flex-wrap gap-1.5">
                      {TECHNICAL_SHAPE_PRESETS.map((preset) => {
                        const selected =
                          technicalDraft.preferredShape.trim().toLowerCase() ===
                          preset.toLowerCase();
                        return (
                          <button
                            key={preset}
                            type="button"
                            onClick={() =>
                              setTechnicalDraft((prev) => ({
                                ...prev,
                                preferredShape: preset,
                              }))
                            }
                            className={`rounded-md border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                              selected
                                ? 'border-mq-gold bg-mq-gold text-mq-black'
                                : 'border-mq-border bg-mq-charcoal text-mq-muted hover:border-mq-gold/50 hover:text-mq-white'
                            }`}
                          >
                            {preset}
                          </button>
                        );
                      })}
                    </div>
                    <input
                      id="crm-tech-shape"
                      data-testid="crm-tech-shape-input"
                      type="text"
                      maxLength={80}
                      value={technicalDraft.preferredShape}
                      onChange={(e) =>
                        setTechnicalDraft((prev) => ({
                          ...prev,
                          preferredShape: e.target.value,
                        }))
                      }
                      placeholder="Ex.: Amendoada curta, Quadrada natural..."
                      className="h-9 w-full rounded-lg border border-mq-border bg-mq-charcoal px-3 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                    />
                  </div>

                  {/* Marca de gel + Tonalidade preferida */}
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <div className="rounded-xl border border-mq-border bg-mq-black p-3">
                      <label
                        htmlFor="crm-tech-gel-brand"
                        className="block text-[11px] font-semibold text-mq-white"
                      >
                        Marca de gel
                      </label>
                      <input
                        id="crm-tech-gel-brand"
                        data-testid="crm-tech-gel-brand-input"
                        type="text"
                        maxLength={120}
                        value={technicalDraft.preferredGelBrand}
                        onChange={(e) =>
                          setTechnicalDraft((prev) => ({
                            ...prev,
                            preferredGelBrand: e.target.value,
                          }))
                        }
                        placeholder="Ex.: Volia Classic Cover, Cuccio..."
                        className="mt-1.5 h-9 w-full rounded-lg border border-mq-border bg-mq-charcoal px-3 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                      />
                    </div>

                    <div className="rounded-xl border border-mq-border bg-mq-black p-3">
                      <label
                        htmlFor="crm-tech-gel-shade"
                        className="block text-[11px] font-semibold text-mq-white"
                      >
                        Tonalidade / Cor preferida
                      </label>
                      <input
                        id="crm-tech-gel-shade"
                        data-testid="crm-tech-gel-shade-input"
                        type="text"
                        maxLength={120}
                        value={technicalDraft.preferredGelShade}
                        onChange={(e) =>
                          setTechnicalDraft((prev) => ({
                            ...prev,
                            preferredGelShade: e.target.value,
                          }))
                        }
                        placeholder="Ex.: Nude Perolado, Natural Pink..."
                        className="mt-1.5 h-9 w-full rounded-lg border border-mq-border bg-mq-charcoal px-3 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                      />
                    </div>
                  </div>

                  {/* Tipo de lâmina ungueal */}
                  <div className="rounded-xl border border-mq-border bg-mq-black p-3">
                    <label
                      htmlFor="crm-tech-nail-plate"
                      className="block text-[11px] font-semibold text-mq-white"
                    >
                      Tipo de lâmina ungueal
                    </label>
                    <input
                      id="crm-tech-nail-plate"
                      data-testid="crm-tech-nail-plate-input"
                      type="text"
                      maxLength={160}
                      value={technicalDraft.nailPlateType}
                      onChange={(e) =>
                        setTechnicalDraft((prev) => ({
                          ...prev,
                          nailPlateType: e.target.value,
                        }))
                      }
                      placeholder="Ex.: Lâmina fina e flexível, oleosa, seca ou normal..."
                      className="mt-1.5 h-9 w-full rounded-lg border border-mq-border bg-mq-charcoal px-3 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                    />
                  </div>

                  {/* Sensibilidades ou alergias */}
                  <div className="rounded-xl border border-amber-400/45 bg-amber-950/20 p-3">
                    <label
                      htmlFor="crm-tech-allergies"
                      className="flex items-center gap-1.5 text-[11px] font-semibold text-amber-200"
                    >
                      <AlertTriangle size={13} aria-hidden="true" />
                      <span>Sensibilidades ou alergias</span>
                    </label>
                    <textarea
                      id="crm-tech-allergies"
                      data-testid="crm-tech-allergies-input"
                      rows={2}
                      maxLength={500}
                      value={technicalDraft.allergiesSensitivities}
                      onChange={(e) =>
                        setTechnicalDraft((prev) => ({
                          ...prev,
                          allergiesSensitivities: e.target.value,
                        }))
                      }
                      placeholder="Informe alergias a primer ácido, acetona, componentes de gel ou sensibilidade a cabine..."
                      className="mt-1.5 w-full resize-none rounded-lg border border-amber-400/40 bg-mq-charcoal px-3 py-2 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-amber-300 focus:outline-none"
                    />
                  </div>

                  {/* Observações técnicas do último atendimento */}
                  <div className="rounded-xl border border-mq-border bg-mq-black p-3">
                    <label
                      htmlFor="crm-tech-notes"
                      className="block text-[11px] font-semibold text-mq-white"
                    >
                      Observações técnicas do último atendimento
                    </label>
                    <textarea
                      id="crm-tech-notes"
                      data-testid="crm-tech-notes-input"
                      rows={3}
                      maxLength={1000}
                      value={technicalDraft.lastServiceNotes}
                      onChange={(e) =>
                        setTechnicalDraft((prev) => ({
                          ...prev,
                          lastServiceNotes: e.target.value,
                        }))
                      }
                      placeholder="Curvatura, tempo de cabine, preparação da cutícula, aderência e recomendações para o retorno..."
                      className="mt-1.5 w-full resize-none rounded-lg border border-mq-border bg-mq-charcoal px-3 py-2 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-mq-border/70 pt-2.5">
                    <span className="text-[11px] text-mq-muted">
                      {technicalSheet?.updatedAt
                        ? `Última atualização: ${formatIsoManaus(technicalSheet.updatedAt)}`
                        : 'Ficha técnica ainda não registrada.'}
                    </span>

                    <button
                      type="submit"
                      data-testid="crm-save-technical-sheet-btn"
                      disabled={savingTechnicalSheet}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-mq-gold px-4 text-xs font-bold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-50"
                    >
                      {savingTechnicalSheet ? (
                        <Loader2
                          size={14}
                          className="animate-spin"
                          aria-hidden="true"
                        />
                      ) : (
                        <Save size={14} aria-hidden="true" />
                      )}
                      <span>
                        {savingTechnicalSheet
                          ? 'Salvando ficha...'
                          : 'Salvar Ficha Técnica'}
                      </span>
                    </button>
                  </div>
                </form>
              ) : dossierTab === 'historico' ? (
                /* ABA 2: HISTÓRICO CRONOLÓGICO DE AGENDAMENTOS E RECIBOS PAGOS */
                <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-hidden">
                  {(detail?.payments ?? []).length > 0 && (
                    <div className="shrink-0 rounded-lg border border-mq-gold/35 bg-mq-black p-2.5">
                      <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-mq-gold">
                        Recibos de Pagamento ({detail?.payments.length ?? 0})
                      </p>
                      <div className="mq-scroll-isolated flex max-h-28 flex-col gap-1.5">
                        {(detail?.payments ?? []).map((pay) => {
                          const isUnpaidDeferred =
                            pay.amountPaid <= 0 &&
                            (pay.paymentType === 'deferred' || pay.status === 'pending');
                          const displayDate = pay.paidAt
                            ? formatDateBR(toStudioIsoDate(pay.paidAt))
                            : pay.dueDate
                              ? `Data: ${formatDateBR(toStudioIsoDate(pay.dueDate))}`
                              : 'Sem data';

                          return (
                            <div
                              key={pay.id}
                              className="flex items-center justify-between gap-2 rounded border border-mq-border bg-mq-charcoal px-2.5 py-1.5 text-[11px]"
                            >
                              <div className="min-w-0">
                                <p className="truncate font-semibold text-mq-white">
                                  {pay.serviceName ?? 'Atendimento'}
                                </p>
                                {isUnpaidDeferred ? (
                                  <p className="mt-0.5 truncate font-mono text-[10px] text-amber-300 tabular-nums">
                                    Aguardando Pagamento ({displayDate}) ·{' '}
                                    {formatPriceBRL(pay.amountPending)}
                                  </p>
                                ) : (
                                  <p className="font-mono text-[10px] text-mq-muted tabular-nums">
                                    {displayDate} · {formatPriceBRL(pay.amountPaid)}
                                  </p>
                                )}
                              </div>
                              {isUnpaidDeferred ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    window.dispatchEvent(
                                      new CustomEvent('mq:open-pendency-modal'),
                                    )
                                  }
                                  className="inline-flex h-7 shrink-0 items-center gap-1 rounded border border-amber-400/55 bg-amber-950/40 px-2 text-[10px] font-semibold text-amber-200 hover:bg-amber-900/50"
                                >
                                  <span>Pendência</span>
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setReceiptTarget({
                                      paymentId: pay.id,
                                      fallback: {
                                        paymentId: pay.id,
                                        appointmentId: pay.appointmentId,
                                        clientId: selectedClient.id,
                                        clientName: selectedClient.fullName,
                                        clientCpf: selectedClient.cpf,
                                        clientPhone: selectedClient.phone,
                                        serviceName: pay.serviceName ?? 'Atendimento',
                                        serviceCategory: pay.serviceCategory ?? null,
                                        bookingCode: pay.bookingCode ?? null,
                                        paymentMethod: pay.method ?? 'pix',
                                        paymentType: pay.paymentType,
                                        paymentStatus: pay.status,
                                        amountPaid: pay.amountPaid,
                                        amountPending: pay.amountPending,
                                        totalServiceValue: pay.amountPaid + pay.amountPending,
                                        notes: pay.notes,
                                        paidAt: pay.paidAt ?? new Date().toISOString(),
                                      },
                                    })
                                  }
                                  className="inline-flex h-7 shrink-0 items-center gap-1 rounded border border-mq-gold/55 bg-mq-black px-2 text-[10px] font-semibold text-mq-gold hover:bg-mq-gold hover:text-mq-black"
                                >
                                  <ReceiptText size={11} aria-hidden="true" />
                                  <span>Recibo</span>
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-mq-border bg-mq-black">
                    <div className="mq-scroll-isolated flex min-h-0 flex-1 flex-col gap-2 p-2.5">
                      {displayHistoryEntries.length === 0 ? (
                        <div className="flex flex-1 flex-col items-center justify-center gap-1.5 text-center text-xs text-mq-muted">
                          <CalendarClock size={20} />
                          <span>Nenhum atendimento registrado ainda.</span>
                        </div>
                      ) : (
                        displayHistoryEntries.map((apt) => (
                          <div
                            key={apt.id}
                            data-testid={`crm-history-row-${apt.id}`}
                            className="shrink-0 rounded-lg border border-mq-border bg-mq-charcoal px-3 py-2"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <p className="truncate text-xs font-semibold text-mq-white">
                                {apt.serviceName}
                              </p>
                              <span className="shrink-0 font-mono text-xs font-semibold text-mq-gold tabular-nums">
                                {formatPriceBRL(apt.chargedAmount)}
                              </span>
                            </div>
                            <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-mq-muted">
                              <span>
                                {formatDateBR(apt.scheduledDate)} às{' '}
                                {formatTimeShort(apt.startTime)}
                              </span>
                              <span className="font-medium text-mq-white/90">
                                {
                                  APPOINTMENT_STATUS_LABELS[
                                    apt.status as keyof typeof APPOINTMENT_STATUS_LABELS
                                  ] ?? apt.status
                                }
                              </span>
                            </div>

                            <div className="mt-1.5 flex justify-end">
                              <button
                                type="button"
                                data-testid={`crm-delete-history-${apt.id}`}
                                onClick={() => {
                                  setConfirmDeleteHistoryId(apt.id);
                                  setDeleteHistoryFinancial(true);
                                }}
                                aria-label={`Excluir histórico de ${apt.serviceName}`}
                                className="inline-flex items-center gap-1 rounded border border-mq-border bg-mq-black px-2 py-1 text-[10px] font-semibold text-mq-muted hover:border-red-400/60 hover:text-red-300"
                              >
                                <Trash2 size={11} aria-hidden="true" />
                                <span>Excluir histórico</span>
                              </button>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                </div>
              ) : dossierTab === 'anotacoes' ? (
                /* ABA 3: ANOTAÇÕES PRIVADAS DA EQUIPE (INVISÍVEIS AO CLIENTE) */
                <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-hidden">
                  <div className="flex shrink-0 items-center gap-2 rounded-lg border border-mq-gold/45 bg-mq-gold/10 px-3 py-2 text-[11px] text-mq-gold">
                    <Lock size={14} className="shrink-0" aria-hidden="true" />
                    <span>
                      Anotações internas restritas à equipe — totalmente
                      invisíveis para a cliente.
                    </span>
                  </div>

                  <form
                    onSubmit={(e) => {
                      void handleSaveNote(e);
                    }}
                    className="flex shrink-0 flex-col gap-2 rounded-lg border border-mq-border bg-mq-black p-2.5"
                  >
                    <textarea
                      data-testid="crm-note-input"
                      rows={2}
                      maxLength={800}
                      value={newNoteText}
                      onChange={(e) => setNewNoteText(e.target.value)}
                      placeholder="Preferências de blindagem, alergias, formato favorito..."
                      className="w-full resize-none rounded-md border border-mq-border bg-mq-charcoal px-3 py-2 text-xs text-mq-white placeholder:text-mq-muted/65 focus:border-mq-gold focus:outline-none"
                    />
                    <div className="flex items-center justify-between gap-2">
                      <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-mq-muted">
                        <input
                          type="checkbox"
                          checked={newNotePinned}
                          onChange={(e) => setNewNotePinned(e.target.checked)}
                          className="accent-mq-gold"
                        />
                        <span>Fixar no topo</span>
                      </label>
                      <button
                        type="submit"
                        data-testid="crm-save-note-btn"
                        disabled={savingNote || newNoteText.trim().length < 2}
                        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-mq-gold px-3.5 text-xs font-semibold text-mq-black hover:opacity-90 disabled:opacity-50"
                      >
                        <Send size={13} aria-hidden="true" />
                        <span>{savingNote ? 'Salvando...' : 'Salvar nota'}</span>
                      </button>
                    </div>
                  </form>

                  <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-mq-border bg-mq-black">
                    <div className="mq-scroll-isolated flex min-h-0 flex-1 flex-col gap-2 p-2.5">
                      {detailNotes.length === 0 ? (
                        <div className="flex flex-1 items-center justify-center text-xs text-mq-muted">
                          Nenhuma anotação privada registrada para esta cliente.
                        </div>
                      ) : (
                        detailNotes.map((note) => (
                          <div
                            key={note.id}
                            data-testid={`crm-note-item-${note.id}`}
                            className={`shrink-0 rounded-lg border p-2.5 ${
                              note.isPinned
                                ? 'border-mq-gold/50 bg-mq-charcoal'
                                : 'border-mq-border bg-mq-charcoal/70'
                            }`}
                          >
                            <p className="text-xs leading-relaxed text-mq-white">
                              {note.noteText}
                            </p>
                            <div className="mt-2 flex items-center justify-between gap-2 text-[10px] text-mq-muted">
                              <span>
                                {note.authorName ?? 'Equipe'} ·{' '}
                                {formatDateBR(toStudioIsoDate(note.createdAt))}
                              </span>

                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    void handleTogglePin(
                                      note.id,
                                      note.isPinned,
                                    );
                                  }}
                                  aria-label={
                                    note.isPinned
                                      ? 'Desafixar anotação'
                                      : 'Fixar anotação'
                                  }
                                  className="inline-flex h-7 w-7 items-center justify-center rounded border border-mq-border bg-mq-black text-mq-muted hover:border-mq-gold/60 hover:text-mq-gold"
                                >
                                  {note.isPinned ? (
                                    <PinOff size={12} />
                                  ) : (
                                    <Pin size={12} />
                                  )}
                                </button>

                                {confirmDeleteNoteId === note.id ? (
                                  <div className="flex items-center gap-1">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        void handleDeleteNote(note.id);
                                      }}
                                      className="rounded border border-red-400/60 bg-red-950/60 px-2 py-1 text-[10px] font-semibold text-red-200"
                                    >
                                      Confirmar
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setConfirmDeleteNoteId(null)
                                      }
                                      className="rounded border border-mq-border px-1.5 py-1 text-[10px] text-mq-muted"
                                    >
                                      Não
                                    </button>
                                  </div>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setConfirmDeleteNoteId(note.id)
                                    }
                                    aria-label="Excluir anotação"
                                    className="inline-flex h-7 w-7 items-center justify-center rounded border border-mq-border bg-mq-black text-mq-muted hover:border-red-400/60 hover:text-red-300"
                                  >
                                    <Trash2 size={12} />
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                </div>
              ) : dossierTab === 'contato' ? (
                /* ABA 4: CONTATO 1 TOQUE (PORTAL DA CLIENTE / CENTRAL DE MENSAGENS + LIGAÇÃO + WHATSAPP + INSTAGRAM) */
                <div className="mq-scroll-isolated flex min-h-0 flex-1 flex-col gap-3 pr-0.5">
                  {/* Envio direto na Central de Mensagens da Cliente */}
                  <div className="space-y-2 rounded-lg border border-mq-gold/55 bg-mq-black p-3">
                    <div className="flex items-center justify-between gap-2">
                      <p className="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-mq-gold uppercase">
                        <Mail size={13} aria-hidden="true" />
                        <span>Enviar direto no Portal da Cliente</span>
                      </p>
                      <span className="rounded border border-emerald-400/45 bg-emerald-950/35 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-200">
                        Cliente Cadastrada
                      </span>
                    </div>
                    <p className="text-[11px] text-mq-muted">
                      Entrega instantânea na <strong className="text-mq-white">Central de Mensagens</strong> da cliente com notificação em tempo real (sem link de pré-cadastro).
                    </p>
                    <textarea
                      rows={3}
                      data-testid="crm-portal-message-input"
                      value={portalMessageText}
                      onChange={(e) => {
                        const val = e.target.value;
                        setPortalMessageText(val);
                        notifyCrmTyping(
                          {
                            conversationId: lastConversationId,
                            clientId: selectedClient.id,
                            adminId: null,
                          },
                          val.trim().length > 0,
                        );
                      }}
                      onBlur={() =>
                        stopCrmTyping({
                          conversationId: lastConversationId,
                          clientId: selectedClient.id,
                          adminId: null,
                        })
                      }
                      placeholder={`Olá, ${selectedClient.fullName.split(' ')[0]}! Passando para agradecer pela confiança e lembrar que seu próximo horário pode ser agendado pelo seu portal.`}
                      className="w-full rounded-lg border border-mq-border bg-mq-charcoal px-2.5 py-2 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                    />
                    {findActiveTypingForChat(crmTypingMap, {
                      conversationId: lastConversationId,
                      clientId: selectedClient.id,
                      expectedSenderRole: 'client',
                    }) && (
                      <p className="flex items-center gap-1.5 text-[11px] font-medium text-mq-gold">
                        <span className="inline-flex items-center gap-0.5" aria-hidden="true">
                          <span className="h-1 w-1 animate-bounce rounded-full bg-mq-gold [animation-delay:-0.2s]" />
                          <span className="h-1 w-1 animate-bounce rounded-full bg-mq-gold [animation-delay:-0.1s]" />
                          <span className="h-1 w-1 animate-bounce rounded-full bg-mq-gold" />
                        </span>
                        <span>{formatTypingShortLabel('client')}</span>
                      </p>
                    )}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      {onOpenConversation ? (
                        <button
                          type="button"
                          data-testid="crm-open-chat-center-btn"
                          onClick={() => {
                            const targetId = selectedClient.id;
                            const convId = lastConversationId;
                            setSelectedClient(null);
                            onOpenConversation({
                              conversationId: convId,
                              clientId: targetId,
                            });
                          }}
                          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-mq-gold/55 bg-mq-charcoal px-3 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black"
                        >
                          <MessageCircle size={13} aria-hidden="true" />
                          <span>Abrir na Central de Mensagens</span>
                        </button>
                      ) : (
                        <span />
                      )}

                      <button
                        type="button"
                        data-testid="crm-send-portal-msg-btn"
                        disabled={
                          sendingPortalMessage ||
                          (portalMessageText.trim().length > 0 &&
                            !hasAtLeastOneLetter(portalMessageText))
                        }
                        onClick={() => {
                          const firstName = selectedClient.fullName.split(' ')[0] || 'Cliente';
                          const content =
                            portalMessageText.trim() ||
                            `Olá, ${firstName}! Obrigada pelo carinho e preferência. Sempre que precisar, seus recibos e horários ficam disponíveis aqui no seu Portal da Cliente. — Mariane Quintiliano Studio`;
                          if (!hasAtLeastOneLetter(content)) {
                            toast.error(
                              'A mensagem precisa conter pelo menos uma letra.',
                            );
                            return;
                          }
                          stopCrmTyping({
                            conversationId: lastConversationId,
                            clientId: selectedClient.id,
                            adminId: null,
                          });
                          setSendingPortalMessage(true);
                          setDetailError(null);
                          void sendDirectMessage(
                            {
                              targetClientId: selectedClient.id,
                              content,
                              senderRoleHint: 'admin',
                            },
                            sessionToken,
                          )
                            .then((res) => {
                              setPortalMessageText('');
                              setLastConversationId(res.conversationId);
                              toast.success(
                                'Mensagem enviada direto na Central de Mensagens da cliente!',
                              );
                            })
                            .catch((err) => {
                              const msg =
                                err instanceof Error
                                  ? err.message
                                  : 'Não foi possível enviar no Portal da Cliente.';
                              setDetailError(msg);
                              toast.error(msg);
                            })
                            .finally(() => {
                              setSendingPortalMessage(false);
                            });
                        }}
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-mq-gold px-3.5 text-xs font-semibold text-mq-black hover:opacity-90 disabled:opacity-50"
                      >
                        {sendingPortalMessage ? (
                          <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                        ) : (
                          <Send size={13} aria-hidden="true" />
                        )}
                        <span>
                          {sendingPortalMessage
                            ? 'Enviando...'
                            : 'Enviar no Portal da Cliente'}
                        </span>
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 rounded-lg border border-mq-gold/45 bg-mq-black p-3">
                    <div className="min-w-0">
                      <p className="text-[11px] text-mq-muted">
                        Ligação direta
                      </p>
                      <p className="font-mono text-sm font-semibold text-mq-white tabular-nums">
                        {formatMaskedPhone(selectedClient.phone)}
                      </p>
                    </div>
                    {telHref ? (
                      <a
                        href={telHref}
                        data-testid="crm-call-phone-btn"
                        className="inline-flex min-h-[42px] shrink-0 items-center gap-1.5 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black hover:opacity-90"
                      >
                        <Phone size={14} aria-hidden="true" />
                        <span>Ligar agora</span>
                      </a>
                    ) : (
                      <span className="text-xs text-mq-muted">
                        Telefone não informado
                      </span>
                    )}
                  </div>

                  <div className="rounded-xl border border-mq-gold/35 bg-mq-black p-3.5 text-xs leading-relaxed text-mq-white/90">
                    <p className="font-semibold text-mq-gold">
                      Canal Oficial para Clientes Cadastradas: Gmail + Push
                    </p>
                    <p className="mt-1 text-[11px] text-mq-muted">
                      Use o envio rápido acima ou a Central de Mensagens para conversar com{' '}
                      <strong className="text-mq-white">{selectedClient.fullName}</strong>.
                      Todas as mensagens, confirmações e recibos são entregues automaticamente via
                      Gmail e Push Inteligente. WhatsApp e Instagram ficam reservados exclusivamente
                      para convites de pré-cadastro.
                    </p>
                  </div>
                </div>
              ) : (
                /* ABA 5: SEGURANÇA / MODERAÇÃO (BLOQUEAR, DESBLOQUEAR, BANIR E EXCLUIR) */
                <div
                  data-testid="crm-security-tab-panel"
                  className="mq-scroll-isolated flex min-h-0 flex-1 flex-col gap-3 pr-0.5"
                >
                  {/* Status atual da conta */}
                  {(() => {
                    const rawStatus =
                      detail?.client.accountStatus ??
                      selectedClient.accountStatus ??
                      'active';
                    const rawBlockedUntil =
                      detail?.client.blockedUntil ??
                      selectedClient.blockedUntil ??
                      null;
                    const effectiveAccount = resolveEffectiveClientAccountStatus(
                      rawStatus,
                      rawBlockedUntil,
                    );
                    const status = effectiveAccount.status;
                    const blockedUntil = effectiveAccount.isExpiredTemporaryBlock
                      ? null
                      : rawBlockedUntil;
                    const blockedClause = effectiveAccount.isExpiredTemporaryBlock
                      ? null
                      : (detail?.client.blockedClauseCode ??
                        selectedClient.blockedClauseCode ??
                        null);
                    const blockedNote = effectiveAccount.isExpiredTemporaryBlock
                      ? null
                      : (detail?.client.blockedReasonNote ??
                        selectedClient.blockedReasonNote ??
                        null);
                    const isBanned = isClientBannedStatus(status);
                    const isBlocked = isClientBlockedStatus(status);
                    const isRestricted = isBanned || isBlocked;

                    return (
                      <>
                        <div
                          className={`rounded-xl border p-3.5 ${
                            isRestricted
                              ? 'border-red-400/50 bg-red-950/25'
                              : 'border-emerald-500/40 bg-emerald-950/20'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              {isRestricted ? (
                                <ShieldOff
                                  size={16}
                                  className="text-red-300"
                                  aria-hidden="true"
                                />
                              ) : (
                                <ShieldCheck
                                  size={16}
                                  className="text-emerald-300"
                                  aria-hidden="true"
                                />
                              )}
                              <div>
                                <p className="text-xs font-semibold text-mq-white">
                                  {status === 'blocked_temporary'
                                    ? 'Conta bloqueada temporariamente'
                                    : status === 'blocked_indefinite' ||
                                        status === 'blocked'
                                      ? 'Conta bloqueada por tempo indeterminado'
                                      : isBanned
                                        ? 'Conta banida definitivamente — histórico preservado'
                                        : 'Conta ativa e regular'}
                                </p>
                                {status === 'blocked_temporary' && blockedUntil && (
                                  <p className="text-[11px] text-amber-200">
                                    Liberação automática prevista:{' '}
                                    <span className="font-mono tabular-nums">
                                      {formatIsoManaus(blockedUntil)}
                                    </span>
                                  </p>
                                )}
                                {blockedClause && (
                                  <p className="mt-0.5 text-[11px] text-mq-muted">
                                    Cláusula registrada:{' '}
                                    <strong className="text-mq-gold">
                                      {blockedClause}
                                    </strong>
                                    {blockedNote ? ` — ${blockedNote}` : ''}
                                  </p>
                                )}
                              </div>
                            </div>

                            {isBlocked && (
                              <button
                                type="button"
                                data-testid="crm-unblock-client-btn"
                                disabled={moderationBusy}
                                onClick={() => {
                                  void handleUnblockClient();
                                }}
                                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-50"
                              >
                                <CheckCircle2 size={14} aria-hidden="true" />
                                <span>
                                  {moderationBusy
                                    ? 'Desbloqueando...'
                                    : 'Desbloquear Cliente'}
                                </span>
                              </button>
                            )}
                          </div>
                        </div>

                        {/* Bloqueio Temporário ou Indeterminado */}
                        <div className="space-y-3 rounded-xl border border-mq-gold/45 bg-mq-black p-3.5">
                          <div className="flex items-center gap-2">
                            <ShieldAlert
                              size={15}
                              className="text-mq-gold"
                              aria-hidden="true"
                            />
                            <h3 className="text-xs font-semibold uppercase tracking-wide text-mq-gold">
                              Bloquear Acesso da Cliente
                            </h3>
                          </div>

                          <div className="grid grid-cols-2 gap-1.5 rounded-lg border border-mq-border bg-mq-charcoal p-1">
                            <button
                              type="button"
                              data-testid="crm-block-type-temporary"
                              onClick={() => setBlockType('temporary')}
                              className={`min-h-[34px] rounded-md text-xs font-semibold transition-colors ${
                                blockType === 'temporary'
                                  ? 'bg-mq-gold text-mq-black'
                                  : 'text-mq-muted hover:text-mq-white'
                              }`}
                            >
                              Temporário (em dias)
                            </button>
                            <button
                              type="button"
                              data-testid="crm-block-type-indefinite"
                              onClick={() => setBlockType('indefinite')}
                              className={`min-h-[34px] rounded-md text-xs font-semibold transition-colors ${
                                blockType === 'indefinite'
                                  ? 'bg-amber-400 text-mq-black'
                                  : 'text-mq-muted hover:text-mq-white'
                              }`}
                            >
                              Indeterminado
                            </button>
                          </div>

                          {blockType === 'temporary' && (
                            <div className="space-y-2.5">
                              <div className="flex items-center gap-2 text-[11px]">
                                <button
                                  type="button"
                                  onClick={() => setBlockDurationMode('days')}
                                  className={`rounded-md border px-2.5 py-1 font-semibold transition-colors ${
                                    blockDurationMode === 'days'
                                      ? 'border-mq-gold bg-mq-gold/15 text-mq-gold'
                                      : 'border-mq-border bg-mq-charcoal text-mq-muted hover:text-mq-white'
                                  }`}
                                >
                                  Por dias
                                </button>
                                <button
                                  type="button"
                                  data-testid="crm-block-duration-date-btn"
                                  onClick={() => setBlockDurationMode('date')}
                                  className={`rounded-md border px-2.5 py-1 font-semibold transition-colors ${
                                    blockDurationMode === 'date'
                                      ? 'border-mq-gold bg-mq-gold/15 text-mq-gold'
                                      : 'border-mq-border bg-mq-charcoal text-mq-muted hover:text-mq-white'
                                  }`}
                                >
                                  Por data limite
                                </button>
                              </div>

                              {blockDurationMode === 'days' ? (
                                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                  <div>
                                    <label
                                      htmlFor="crm-block-days"
                                      className="block text-[11px] font-medium text-mq-white"
                                    >
                                      Duração do bloqueio (dias)
                                    </label>
                                    <input
                                      id="crm-block-days"
                                      data-testid="crm-block-days-input"
                                      type="number"
                                      min={1}
                                      max={365}
                                      value={blockDays}
                                      onChange={(e) =>
                                        setBlockDays(
                                          Math.max(
                                            1,
                                            Math.min(365, Number(e.target.value) || 1),
                                          ),
                                        )
                                      }
                                      className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-charcoal px-3 font-mono text-xs text-mq-white focus:border-mq-gold focus:outline-none tabular-nums"
                                    />
                                  </div>
                                  <div className="flex flex-col justify-center rounded-lg border border-mq-gold/30 bg-mq-charcoal px-3 py-2">
                                    <span className="text-[10px] text-mq-muted">
                                      Liberação automática prevista
                                    </span>
                                    <span
                                      data-testid="crm-block-release-preview"
                                      className="mt-0.5 font-mono text-xs font-semibold text-mq-gold tabular-nums"
                                    >
                                      {formatManausReleaseDate(blockDays)}
                                    </span>
                                  </div>
                                </div>
                              ) : (
                                <div>
                                  <label
                                    htmlFor="crm-block-until-date"
                                    className="block text-[11px] font-medium text-mq-white"
                                  >
                                    Bloqueada até a data
                                  </label>
                                  <input
                                    id="crm-block-until-date"
                                    data-testid="crm-block-until-date-input"
                                    type="date"
                                    min={toStudioIsoDate(new Date())}
                                    value={blockUntilDate}
                                    onChange={(e) => setBlockUntilDate(e.target.value)}
                                    className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-charcoal px-3 font-mono text-xs text-mq-white [color-scheme:dark] focus:border-mq-gold focus:outline-none"
                                  />
                                </div>
                              )}
                            </div>
                          )}

                          <div>
                            <label
                              htmlFor="crm-block-clause"
                              className="block text-[11px] font-medium text-mq-white"
                            >
                              Cláusula violada (opcional)
                            </label>
                            <select
                              id="crm-block-clause"
                              data-testid="crm-block-clause-select"
                              value={blockClauseCode}
                              onChange={(e) => setBlockClauseCode(e.target.value)}
                              className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-charcoal px-3 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                            >
                              <option value="">
                                Nenhuma cláusula específica (opcional)
                              </option>
                              {policyClauses.map((clause) => (
                                <option
                                  key={clause.clauseCode}
                                  value={clause.clauseCode}
                                >
                                  {clause.clauseCode} — {clause.title}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div>
                            <label
                              htmlFor="crm-block-note"
                              className="block text-[11px] font-medium text-mq-white"
                            >
                              Motivo do bloqueio
                            </label>
                            <textarea
                              id="crm-block-note"
                              rows={2}
                              maxLength={400}
                              value={blockReasonNote}
                              onChange={(e) => setBlockReasonNote(e.target.value)}
                              placeholder="Descreva o motivo do bloqueio para registro administrativo..."
                              className="mt-1 w-full resize-none rounded-lg border border-mq-border bg-mq-charcoal px-3 py-2 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                            />
                          </div>

                          {activeFutureAppointmentsCount > 0 && (
                            <label
                              data-testid="crm-block-cancel-future-wrapper"
                              className="flex cursor-pointer items-start gap-2 rounded-lg border border-amber-400/45 bg-amber-950/25 p-2.5 text-xs text-amber-100"
                            >
                              <input
                                type="checkbox"
                                data-testid="crm-block-cancel-future-checkbox"
                                checked={blockCancelFutureAppointments}
                                onChange={(e) =>
                                  setBlockCancelFutureAppointments(e.target.checked)
                                }
                                className="mt-0.5 h-4 w-4 shrink-0 accent-amber-400"
                              />
                              <span className="leading-relaxed">
                                Cancelar automaticamente os{' '}
                                <strong className="font-semibold text-amber-200">
                                  {activeFutureAppointmentsCount} agendamento(s) futuro(s) ativo(s)
                                </strong>{' '}
                                desta cliente e liberar os horários
                              </span>
                            </label>
                          )}

                          <p className="rounded-lg border border-mq-border bg-mq-charcoal/70 px-3 py-2 text-[11px] leading-relaxed text-mq-muted">
                            Atendimentos já concluídos permanecem salvos apenas no
                            histórico em Arquivos e no Caixa.
                          </p>

                          <div className="flex justify-end">
                            <button
                              type="button"
                              data-testid="crm-confirm-block-btn"
                              disabled={moderationBusy}
                              onClick={() => {
                                void handleBlockClientSubmit();
                              }}
                              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-amber-400 px-4 text-xs font-bold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-50"
                            >
                              {moderationBusy ? (
                                <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                              ) : (
                                <ShieldOff size={14} aria-hidden="true" />
                              )}
                              <span>
                                {moderationBusy
                                  ? 'Aplicando bloqueio...'
                                  : blockType === 'temporary'
                                    ? blockDurationMode === 'date' && blockUntilDate
                                      ? `Bloquear até ${formatDateBR(blockUntilDate)}`
                                      : `Bloquear por ${blockDays} dia(s)`
                                    : 'Bloquear por tempo indeterminado'}
                              </span>
                            </button>
                          </div>
                        </div>

                        {/* Banimento preservador: acesso revogado, histórico mantido */}
                        <div className="space-y-2.5 rounded-xl border border-red-500/45 bg-red-950/20 p-3.5">
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <h3 className="text-xs font-semibold uppercase tracking-wide text-red-300">
                                Banir Conta e Preservar Histórico
                              </h3>
                              <p className="mt-1 text-[11px] leading-relaxed text-mq-muted">
                                Banimento definitivo: revoga o acesso no sistema e
                                bloqueia permanentemente CPF, telefone e e-mail contra
                                novo cadastro. Pagamentos, recibos e atendimentos
                                concluídos permanecem preservados em Arquivos e no Caixa.
                              </p>
                            </div>
                          </div>

                          {banModalStep === 0 ? (
                            <button
                              type="button"
                              data-testid="crm-open-ban-step1-btn"
                              disabled={moderationBusy}
                              onClick={() => {
                                setBanModalStep(1);
                                setBanConfirmChecked(false);
                              }}
                              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-red-400/60 bg-mq-black px-3.5 text-xs font-semibold text-red-200 transition-colors hover:bg-red-950/70"
                            >
                              <Trash2 size={14} aria-hidden="true" />
                              <span>Iniciar banimento preservador</span>
                            </button>
                          ) : banModalStep === 1 ? (
                            <div className="space-y-2.5 rounded-lg border border-red-400/40 bg-mq-black p-3">
                              <p className="text-[11px] font-semibold text-red-300">
                                Etapa 1 de 2 · Motivo e cláusula violada
                              </p>
                              <div>
                                <label
                                  htmlFor="crm-ban-clause"
                                  className="block text-[11px] font-medium text-mq-white"
                                >
                                  Cláusula violada (opcional)
                                </label>
                                <select
                                  id="crm-ban-clause"
                                  data-testid="crm-ban-clause-select"
                                  value={banClauseCode}
                                  onChange={(e) => setBanClauseCode(e.target.value)}
                                  className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-charcoal px-3 text-xs text-mq-white focus:border-red-400 focus:outline-none"
                                >
                                  <option value="">
                                    Nenhuma cláusula específica (opcional)
                                  </option>
                                  {policyClauses.map((clause) => (
                                    <option
                                      key={clause.clauseCode}
                                      value={clause.clauseCode}
                                    >
                                      {clause.clauseCode} — {clause.title}
                                    </option>
                                  ))}
                                </select>
                              </div>
                              <div>
                                <label
                                  htmlFor="crm-ban-note"
                                  className="block text-[11px] font-medium text-mq-white"
                                >
                                  Motivo do banimento
                                </label>
                                <textarea
                                  id="crm-ban-note"
                                  rows={2}
                                  maxLength={400}
                                  value={banReasonNote}
                                  onChange={(e) => setBanReasonNote(e.target.value)}
                                  placeholder="Detalhes internos para auditoria do banimento..."
                                  className="mt-1 w-full resize-none rounded-lg border border-mq-border bg-mq-charcoal px-3 py-2 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-red-400 focus:outline-none"
                                />
                              </div>
                              <div className="flex items-center justify-end gap-2">
                                <button
                                  type="button"
                                  onClick={() => setBanModalStep(0)}
                                  className="inline-flex h-9 items-center rounded-lg border border-mq-border px-3 text-xs text-mq-muted hover:text-mq-white"
                                >
                                  Cancelar
                                </button>
                                <button
                                  type="button"
                                  data-testid="crm-ban-next-step2-btn"
                                  onClick={() => setBanModalStep(2)}
                                  className="inline-flex h-9 items-center rounded-lg bg-red-600 px-3.5 text-xs font-semibold text-white hover:opacity-90"
                                >
                                  Avançar para confirmação
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="space-y-2.5 rounded-lg border border-red-400/60 bg-mq-black p-3">
                              <p className="text-[11px] font-semibold text-red-300">
                                Etapa 2 de 2 · Confirmação do banimento preservador ({banClauseCode})
                              </p>
                              <p className="text-xs leading-relaxed text-mq-white/90">
                                O perfil de{' '}
                                <strong>{selectedClient.fullName}</strong> será ofuscado
                                e o acesso revogado. E-mail/CPF/telefone ficarão
                                impedidos de criar nova conta via hash, enquanto os
                                dados financeiros e o histórico serão preservados.
                              </p>
                              {activeFutureAppointmentsCount > 0 && (
                                <p className="rounded-lg border border-amber-400/45 bg-amber-950/30 px-2.5 py-2 text-[11px] text-amber-100">
                                  Os{' '}
                                  <strong>
                                    {activeFutureAppointmentsCount} agendamento(s) futuro(s) ativo(s)
                                  </strong>{' '}
                                  serão cancelados automaticamente e os horários serão liberados.
                                </p>
                              )}
                              <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-red-400/40 bg-red-950/30 p-2.5 text-xs text-mq-white">
                                <input
                                  type="checkbox"
                                  data-testid="crm-ban-confirm-checkbox"
                                  checked={banConfirmChecked}
                                  onChange={(e) =>
                                    setBanConfirmChecked(e.target.checked)
                                  }
                                  className="mt-0.5 h-4 w-4 shrink-0 accent-red-500"
                                />
                                <span>
                                  Confirmo o banimento preservador: revogação de acesso,
                                  ofuscação do perfil e manutenção do histórico.
                                </span>
                              </label>
                              <div className="flex items-center justify-end gap-2">
                                <button
                                  type="button"
                                  disabled={moderationBusy}
                                  onClick={() => setBanModalStep(1)}
                                  className="inline-flex h-9 items-center rounded-lg border border-mq-border px-3 text-xs text-mq-muted hover:text-mq-white"
                                >
                                  Voltar
                                </button>
                                <button
                                  type="button"
                                  data-testid="crm-confirm-ban-final-btn"
                                  disabled={moderationBusy || !banConfirmChecked}
                                  onClick={() => {
                                    void handleBanAndEraseClient();
                                  }}
                                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-red-600 px-4 text-xs font-bold text-white hover:opacity-90 disabled:opacity-45"
                                >
                                  {moderationBusy ? (
                                    <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                                  ) : (
                                    <Trash2 size={13} aria-hidden="true" />
                                  )}
                                  <span>
                                    {moderationBusy
                                      ? 'Banindo e preservando dados...'
                                      : 'Confirmar Banimento Preservador'}
                                  </span>
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      </>
                    );
                  })()}
                </div>
              )}
            </div>
          </aside>
        </div>
      )}
      <AdminPreRegistrationModal
        open={preRegModalOpen}
        sessionToken={sessionToken}
        preRegisteredClients={preRegisteredClients}
        onClose={() => setPreRegModalOpen(false)}
        onChanged={(nextList, feedbackMessage) => {
          setPreRegisteredClients(nextList);
          if (feedbackMessage) {
            toast.success(feedbackMessage);
          }
          void loadCrm(true);
        }}
      />

      <PreRegisteredDeleteConfirmModal
        target={deletePreRegTarget}
        sessionToken={sessionToken}
        onClose={() => setDeletePreRegTarget(null)}
        onDeleted={(deletedId) => {
          setDeletePreRegTarget(null);
          setPreRegisteredClients((prev) =>
            prev.filter((item) => item.id !== deletedId),
          );
          void loadCrm(true);
        }}
      />

      {/* Modal de confirmação de exclusão de histórico na Ficha da Cliente */}
      {confirmDeleteHistoryTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="crm-delete-history-modal-title"
          data-testid="crm-delete-history-modal"
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-3 sm:p-5"
          onClick={(e) => {
            if (e.target === e.currentTarget && !deletingHistoryId) {
              setConfirmDeleteHistoryId(null);
            }
          }}
        >
          <div className="w-full max-w-md overflow-hidden rounded-xl border border-red-400/50 bg-mq-charcoal shadow-2xl">
            <header className="flex items-start justify-between gap-3 border-b border-mq-border bg-mq-black px-4 py-3">
              <div className="flex items-center gap-2">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-red-400/40 bg-red-950/50 text-red-300">
                  <AlertTriangle size={16} aria-hidden="true" />
                </span>
                <h2
                  id="crm-delete-history-modal-title"
                  className="font-display text-base font-semibold text-mq-white"
                >
                  Excluir histórico da cliente
                </h2>
              </div>
              <button
                type="button"
                disabled={Boolean(deletingHistoryId)}
                onClick={() => setConfirmDeleteHistoryId(null)}
                aria-label="Fechar confirmação de exclusão de histórico"
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted hover:text-mq-white"
              >
                <X size={15} aria-hidden="true" />
              </button>
            </header>

            <div className="space-y-3 p-4">
              <p className="text-xs leading-relaxed text-mq-white/90">
                Confirme a exclusão deste atendimento do histórico de{' '}
                <strong className="font-semibold text-mq-white">
                  {selectedClient?.fullName ?? 'cliente'}
                </strong>
                .
              </p>

              <div className="rounded-lg border border-mq-border bg-mq-black px-3 py-2.5">
                <p className="truncate text-xs font-semibold text-mq-white">
                  {confirmDeleteHistoryTarget.serviceName}
                </p>
                <div className="mt-1 flex items-center justify-between text-[11px] text-mq-muted">
                  <span>
                    {formatDateBR(confirmDeleteHistoryTarget.scheduledDate)} às{' '}
                    {formatTimeShort(confirmDeleteHistoryTarget.startTime)}
                  </span>
                  <span className="font-mono font-semibold text-mq-gold tabular-nums">
                    {formatPriceBRL(confirmDeleteHistoryTarget.chargedAmount)}
                  </span>
                </div>
              </div>

              <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-red-400/35 bg-red-950/25 p-3 text-xs text-red-100">
                <input
                  type="checkbox"
                  data-testid="crm-delete-history-financial-checkbox"
                  checked={deleteHistoryFinancial}
                  onChange={(e) => setDeleteHistoryFinancial(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 accent-red-500"
                />
                <span>
                  Remover também eventual lançamento financeiro vinculado no
                  Caixa
                </span>
              </label>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={Boolean(deletingHistoryId)}
                  onClick={() => setConfirmDeleteHistoryId(null)}
                  className="min-h-[38px] rounded-lg border border-mq-border px-4 text-xs font-semibold text-mq-muted hover:text-mq-white"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  data-testid={`crm-confirm-delete-history-${confirmDeleteHistoryTarget.id}`}
                  disabled={Boolean(deletingHistoryId)}
                  onClick={() =>
                    void handleDeleteHistoryItem(confirmDeleteHistoryTarget.id)
                  }
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-red-600 px-4 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50"
                >
                  {deletingHistoryId ? (
                    <Loader2
                      size={13}
                      className="animate-spin"
                      aria-hidden="true"
                    />
                  ) : (
                    <Trash2 size={13} aria-hidden="true" />
                  )}
                  <span>
                    {deletingHistoryId ? 'Excluindo...' : 'Excluir histórico'}
                  </span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <PaymentReceiptModal
        open={Boolean(receiptTarget)}
        paymentId={receiptTarget?.paymentId ?? null}
        fallback={receiptTarget?.fallback ?? null}
        sessionToken={sessionToken}
        audience="admin"
        onClose={() => setReceiptTarget(null)}
      />
    </div>
  );
}
