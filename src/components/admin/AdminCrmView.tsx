import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  CalendarClock,
  CheckCircle2,
  FileText,
  Instagram,
  Loader2,
  Lock,
  Mail,
  MessageCircle,
  Phone,
  Pin,
  PinOff,
  ReceiptText,
  RefreshCw,
  Search,
  Send,
  Trash2,
  UserCheck,
  UserPlus,
  UserX,
  X,
} from 'lucide-react';
import { useAdaptiveDeviceShell } from '../../hooks/useAdaptiveDeviceShell';
import { useAutoDismiss } from '../../hooks/useAutoDismiss';
import { translateSupabaseError } from '../../lib/safeSupabaseCall';
import { fetchAdminPreRegisteredClients } from '../../services/appointmentsService';
import { sendStudioDirectMessageToClient } from '../../services/clientMessagesService';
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
import { formatPriceBRL } from '../../utils/catalog';
import {
  buildCrmWhatsappTemplates,
  buildTelHref,
  filterClientsPredictive,
  formatMaskedCpf,
  formatMaskedPhone,
  type CrmClientSummary,
} from '../../utils/crmFinance';
import {
  buildCrmClientDossierPdfSpec,
  buildCrmDirectoryPdfSpec,
} from '../../utils/pdfDocumentSpecs';
import { downloadStudioPdf } from '../../utils/pdfStudioEngine';
import {
  APPOINTMENT_STATUS_LABELS,
  formatDateBR,
  formatTimeShort,
  toStudioIsoDate,
  type PreRegisteredClientRecord,
} from '../../utils/scheduling';
import type { ReceiptFallbackInput } from '../../utils/receiptFormatting';
import {
  openExternalMessengerLink,
  resolveInstagramDirectHref,
  STUDIO_OFFICIAL_INSTAGRAM_HANDLE,
} from '../../utils/whatsapp';
import { PaymentReceiptModal } from '../common/PaymentReceiptModal';
import {
  AdminPreRegistrationModal,
  ContactChannelBadge,
} from './PreRegistrationChannelControls';

interface AdminCrmViewProps {
  readonly sessionToken?: string | null;
}

type DossierTab = 'dados' | 'historico' | 'anotacoes' | 'contato';

export function AdminCrmView({ sessionToken = null }: AdminCrmViewProps) {
  const { shellMode } = useAdaptiveDeviceShell();
  const isDesktop = shellMode === 'desktop';
  const cached = peekCachedAdminCrm();

  const [crmPayload, setCrmPayload] = useState<AdminCrmPayload | null>(
    () => cached ?? null,
  );
  const [loading, setLoading] = useState<boolean>(!cached);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Busca preditiva fixa + filtro de status (incluindo Pré-cadastros)
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<
    'all' | 'active' | 'inactive' | 'prereg'
  >('all');
  const [preRegisteredClients, setPreRegisteredClients] = useState<
    PreRegisteredClientRecord[]
  >([]);
  const [preRegModalOpen, setPreRegModalOpen] = useState<boolean>(false);
  const [crmNotice, setCrmNotice] = useState<string | null>(null);

  // Ficha Individual da Cliente (Drawer / Modal em 4 abas)
  const [selectedClient, setSelectedClient] = useState<CrmClientSummary | null>(
    null,
  );
  const [dossierTab, setDossierTab] = useState<DossierTab>('dados');
  const [detail, setDetail] = useState<AdminClientDetailPayload | null>(null);
  const [detailLoading, setDetailLoading] = useState<boolean>(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  useAutoDismiss(crmNotice, () => setCrmNotice(null));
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

  // Mensagem direta para o Portal da Cliente (clientes cadastradas — sem link de pré-cadastro)
  const [portalMessageText, setPortalMessageText] = useState<string>('');
  const [sendingPortalMessage, setSendingPortalMessage] = useState<boolean>(false);
  const [portalMessageNotice, setPortalMessageNotice] = useState<string | null>(null);
  useAutoDismiss(portalMessageNotice, () => setPortalMessageNotice(null), 5000);

  const loadCrm = useCallback(
    async (force = false) => {
      if (force) setRefreshing(true);
      else if (!crmPayload) setLoading(true);
      setErrorMsg(null);
      try {
        const [crmResult, preResult] = await Promise.allSettled([
          fetchAdminCrm(sessionToken, { force }),
          fetchAdminPreRegisteredClients(sessionToken),
        ]);
        if (crmResult.status === 'rejected') {
          throw crmResult.reason;
        }
        setCrmPayload(crmResult.value);
        if (preResult.status === 'fulfilled') {
          setPreRegisteredClients(preResult.value);
        } else {
          setPreRegisteredClients(crmResult.value.preRegisteredClients ?? []);
          setErrorMsg(
            translateSupabaseError(
              preResult.reason,
              'Não foi possível atualizar a lista de pré-cadastros.',
            ),
          );
        }
      } catch (err) {
        setErrorMsg(
          translateSupabaseError(err, 'Falha ao carregar lista de clientes.'),
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [sessionToken, crmPayload],
  );

  useEffect(() => {
    void loadCrm(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionToken]);

  const openDossier = async (client: CrmClientSummary) => {
    setSelectedClient(client);
    setDossierTab('dados');
    setNewNoteText('');
    setNewNotePinned(false);
    setConfirmDeleteNoteId(null);
    setDetailError(null);
    setDetailLoading(true);
    try {
      const data = await fetchAdminClientDetail(client.id, sessionToken);
      setDetail(data);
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

  const refreshSelectedDossier = useCallback(async () => {
    if (!selectedClient) return;
    try {
      const data = await fetchAdminClientDetail(selectedClient.id, sessionToken);
      setDetail(data);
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

  useEffect(() => {
    const onFinanceUpdated = () => {
      void loadCrm(true);
      if (selectedClient) {
        void refreshSelectedDossier();
      }
    };
    window.addEventListener('mq:finance-updated', onFinanceUpdated);
    return () => {
      window.removeEventListener('mq:finance-updated', onFinanceUpdated);
    };
  }, [loadCrm, selectedClient, refreshSelectedDossier]);

  const filteredClients = useMemo(() => {
    const base = crmPayload?.clients ?? [];
    const byQuery = filterClientsPredictive(base, searchQuery);
    if (statusFilter === 'all' || statusFilter === 'prereg') return byQuery;
    return byQuery.filter((c) => c.activityStatus === statusFilter);
  }, [crmPayload?.clients, searchQuery, statusFilter]);

  const pendingPreRegistered = useMemo(
    () => preRegisteredClients.filter((p) => !p.claimedUserId),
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
      (crmPayload?.clients ?? []).filter((c) => c.activityStatus === 'active')
        .length,
    [crmPayload?.clients],
  );
  const inactiveCount = useMemo(
    () =>
      (crmPayload?.clients ?? []).filter((c) => c.activityStatus === 'inactive')
        .length,
    [crmPayload?.clients],
  );

  const detailAppointments = detail?.appointments ?? [];
  const detailNotes = detail?.notes ?? [];

  const whatsappTemplates = useMemo(() => {
    if (!selectedClient) return [];
    const nextApt = (detail?.appointments ?? []).find(
      (a) => a.status === 'confirmed' || a.status === 'pending',
    );
    const lastPay = (detail?.payments ?? []).find((p) => p.status === 'paid');
    const origin =
      typeof window !== 'undefined' ? window.location.origin : '';
    return buildCrmWhatsappTemplates({
      clientName: selectedClient.fullName,
      clientPhone: selectedClient.phone,
      nextAppointment: nextApt
        ? {
            serviceName: nextApt.serviceName,
            scheduledDate: nextApt.scheduledDate,
            startTime: nextApt.startTime,
          }
        : null,
      lastPayment: lastPay
        ? {
            serviceName: lastPay.serviceName,
            amountPaid: lastPay.amountPaid,
            amountPending: lastPay.amountPending,
            method: lastPay.method,
            paymentType: lastPay.paymentType,
          }
        : null,
      portalUrl: origin,
    });
  }, [selectedClient, detail]);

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
      await refreshSelectedDossier();
    } catch (err) {
      setDetailError(
        err instanceof Error ? err.message : 'Erro ao salvar anotação.',
      );
    } finally {
      setSavingNote(false);
    }
  };

  const handleTogglePin = async (noteId: string, currentPinned: boolean) => {
    setDetailError(null);
    try {
      await toggleAdminClientNotePin(noteId, !currentPinned, sessionToken);
      await refreshSelectedDossier();
    } catch (err) {
      setDetailError(
        translateSupabaseError(err, 'Não foi possível fixar/desafixar a anotação.'),
      );
    }
  };

  const handleDeleteNote = async (noteId: string) => {
    setDetailError(null);
    try {
      await deleteAdminClientNote(noteId, sessionToken);
      setConfirmDeleteNoteId(null);
      await refreshSelectedDossier();
    } catch (err) {
      setDetailError(
        translateSupabaseError(err, 'Não foi possível excluir a anotação.'),
      );
    }
  };

  const telHref = selectedClient ? buildTelHref(selectedClient.phone) : null;

  return (
    <div
      data-testid="admin-crm-view"
      className="flex h-full min-h-0 w-full flex-col gap-2.5 overflow-hidden px-3 py-2.5 lg:gap-3 lg:px-5 lg:py-3.5"
    >
      {/* Barra superior fixa: Título + Busca Preditiva + Filtros */}
      <header className="flex shrink-0 flex-col gap-2">
        <div
          className={`flex gap-2 ${
            isDesktop ? 'items-center justify-between' : 'flex-col'
          }`}
        >
          <div className="min-w-0">
            <h1 className="font-display text-lg font-semibold leading-tight text-mq-white lg:text-xl">
              CRM de Clientes
            </h1>
            <p className="text-[11px] text-mq-muted">
              Ficha cadastral, histórico, anotações privadas e contato em 1 toque.
            </p>
          </div>

          <div
            className={`flex shrink-0 items-center gap-1.5 ${
              isDesktop ? 'justify-end' : 'justify-between'
            }`}
          >
            <button
              type="button"
              data-testid="crm-export-pdf-btn"
              onClick={() => {
                const filterLabel =
                  statusFilter === 'active'
                    ? 'Clientes ativas (últimos 30 dias)'
                    : statusFilter === 'inactive'
                      ? 'Clientes inativas'
                      : statusFilter === 'prereg'
                        ? 'Pré-cadastros pendentes'
                        : 'Base completa de clientes';
                const spec = buildCrmDirectoryPdfSpec(
                  filteredClients,
                  filteredPreRegistered,
                  filterLabel,
                );
                const result = downloadStudioPdf(spec);
                setCrmNotice(`Relatório CRM emitido em PDF (${result.filename}).`);
              }}
              disabled={loading}
              aria-label="Exportar relatório de clientes em PDF"
              className="inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-lg border border-mq-gold/55 bg-mq-charcoal px-3 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black disabled:opacity-50 whitespace-nowrap"
            >
              <FileText size={14} aria-hidden="true" />
              <span>{isDesktop ? 'Exportar PDF' : 'PDF'}</span>
            </button>

            <button
              type="button"
              data-testid="crm-open-prereg-btn"
              onClick={() => setPreRegModalOpen(true)}
              className={`inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-3 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 whitespace-nowrap ${
                isDesktop ? 'shrink-0' : 'flex-1'
              }`}
            >
              <UserPlus size={14} aria-hidden="true" />
              <span>Pré-cadastro</span>
            </button>

            <button
              type="button"
              onClick={() => {
                void loadCrm(true);
              }}
              disabled={refreshing}
              aria-label="Atualizar CRM"
              className="inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-lg border border-mq-border bg-mq-charcoal px-3 text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold/60 hover:text-mq-gold"
            >
              <RefreshCw
                size={14}
                className={refreshing ? 'animate-spin text-mq-gold' : ''}
                aria-hidden="true"
              />
              {isDesktop && <span>Atualizar</span>}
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

          <div className="grid shrink-0 grid-cols-4 gap-1 rounded-lg border border-mq-border bg-mq-charcoal p-1">
            <button
              type="button"
              onClick={() => setStatusFilter('all')}
              className={`min-h-[32px] rounded-md px-2 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                statusFilter === 'all'
                  ? 'bg-mq-gold text-mq-black'
                  : 'text-mq-muted hover:text-mq-white'
              }`}
            >
              Todas ({crmPayload?.clients.length ?? 0})
            </button>
            <button
              type="button"
              onClick={() => setStatusFilter('active')}
              className={`min-h-[32px] rounded-md px-2 text-[11px] font-semibold transition-colors whitespace-nowrap ${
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
              className={`min-h-[32px] rounded-md px-2 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                statusFilter === 'inactive'
                  ? 'bg-mq-gold text-mq-black'
                  : 'text-mq-muted hover:text-mq-white'
              }`}
            >
              Inativas ({inactiveCount})
            </button>
            <button
              type="button"
              data-testid="crm-filter-prereg-btn"
              onClick={() => setStatusFilter('prereg')}
              className={`min-h-[32px] rounded-md px-2 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                statusFilter === 'prereg'
                  ? 'bg-mq-gold text-mq-black'
                  : 'text-mq-muted hover:text-mq-white'
              }`}
            >
              Pré-cad. ({pendingPreRegistered.length})
            </button>
          </div>
        </div>
      </header>

      {crmNotice && (
        <div
          role="status"
          className="flex shrink-0 items-center justify-between gap-2 rounded-lg border border-mq-gold/45 bg-mq-gold/10 px-3 py-1.5 text-xs text-mq-white"
        >
          <span className="truncate">{crmNotice}</span>
          <button
            type="button"
            onClick={() => setCrmNotice(null)}
            aria-label="Fechar aviso"
            className="shrink-0 text-mq-muted hover:text-mq-white"
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      )}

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
                    <div className="flex items-center gap-2">
                      <p className="truncate text-xs font-semibold text-mq-white sm:text-sm">
                        {pre.firstName}
                      </p>
                      <ContactChannelBadge channel={pre.contactChannel} />
                    </div>
                    <p className="mt-1 truncate font-mono text-[11px] text-mq-muted">
                      {pre.contactChannel === 'instagram'
                        ? 'Telefone será informado ao concluir cadastro pelo link único'
                        : pre.phone ?? 'Sem telefone'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPreRegModalOpen(true)}
                    className="inline-flex min-h-[36px] shrink-0 items-center rounded-lg border border-mq-gold/55 bg-mq-charcoal px-3 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black whitespace-nowrap"
                  >
                    Gerenciar
                  </button>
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
              return (
                <div
                  key={client.id}
                  data-testid={`crm-client-row-${client.id}`}
                  className="flex shrink-0 items-center justify-between gap-3 rounded-lg border border-mq-border bg-mq-black px-3 py-2.5 transition-colors hover:border-mq-gold/45"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <p className="truncate text-xs font-semibold text-mq-white sm:text-sm">
                        {client.fullName}
                      </p>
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
                    setCrmNotice(`Ficha da cliente emitida em PDF (${result.filename}).`);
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

            {/* 4 Abas fixas da Ficha */}
            <nav
              aria-label="Abas da ficha da cliente"
              className="grid shrink-0 grid-cols-4 gap-1 border-b border-mq-border bg-mq-black/70 p-1.5"
            >
              {(
                [
                  { id: 'dados', label: 'Dados' },
                  { id: 'historico', label: 'Histórico' },
                  { id: 'anotacoes', label: 'Anotações' },
                  { id: 'contato', label: 'Contato' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  data-testid={`crm-tab-${tab.id}`}
                  onClick={() => setDossierTab(tab.id)}
                  className={`min-h-[38px] rounded-md text-xs font-semibold transition-colors ${
                    dossierTab === tab.id
                      ? 'bg-mq-gold text-mq-black'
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
                /* ABA 1: DADOS CADASTRAIS + TOTAL GASTO ACUMULADO */
                <div className="flex flex-col gap-3">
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
                    <div className="flex justify-between gap-2">
                      <span className="text-mq-muted">Atendimentos</span>
                      <span className="font-mono text-mq-white tabular-nums">
                        {selectedClient.completedAppointments} concluídos ·{' '}
                        {selectedClient.cancelledAppointments} cancelamentos
                      </span>
                    </div>
                  </div>
                </div>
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
                      {detailAppointments.length === 0 ? (
                        <div className="flex flex-1 flex-col items-center justify-center gap-1.5 text-center text-xs text-mq-muted">
                          <CalendarClock size={20} />
                          <span>Nenhum atendimento registrado ainda.</span>
                        </div>
                      ) : (
                        detailAppointments.map((apt) => (
                          <div
                            key={apt.id}
                            className="shrink-0 rounded-lg border border-mq-border bg-mq-charcoal px-3 py-2"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <p className="truncate text-xs font-semibold text-mq-white">
                                {apt.serviceName}
                              </p>
                              <span className="shrink-0 font-mono text-xs font-semibold text-mq-gold tabular-nums">
                                {formatPriceBRL(apt.price)}
                              </span>
                            </div>
                            <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-mq-muted">
                              <span>
                                {formatDateBR(apt.scheduledDate)} às{' '}
                                {formatTimeShort(apt.startTime)}
                              </span>
                              <span className="font-medium text-mq-white/90">
                                {APPOINTMENT_STATUS_LABELS[apt.status]}
                              </span>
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
              ) : (
                /* ABA 4: CONTATO 1 TOQUE (PORTAL DA CLIENTE + LIGAÇÃO + WHATSAPP BUSINESS + INSTAGRAM DIRECT) */
                <div className="flex flex-col gap-3">
                  {/* Envio direto no Portal da Cliente (clientes cadastradas — sem link de pré-cadastro) */}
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
                      Entrega instantânea na aba <strong className="text-mq-white">Mensagens e Recibos</strong> do sistema da cliente (sem link de cadastro).
                    </p>
                    <textarea
                      rows={3}
                      value={portalMessageText}
                      onChange={(e) => setPortalMessageText(e.target.value)}
                      placeholder={`Olá, ${selectedClient.fullName.split(' ')[0]}! Passando para agradecer pela confiança e lembrar que seu próximo horário pode ser agendado pelo seu portal.`}
                      className="w-full rounded-lg border border-mq-border bg-mq-charcoal px-2.5 py-2 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                    />
                    {portalMessageNotice && (
                      <div className="flex items-center gap-1.5 rounded-md border border-emerald-400/45 bg-emerald-950/35 px-2.5 py-1.5 text-[11px] text-emerald-100">
                        <CheckCircle2 size={13} className="shrink-0 text-emerald-300" aria-hidden="true" />
                        <span>{portalMessageNotice}</span>
                      </div>
                    )}
                    <div className="flex justify-end">
                      <button
                        type="button"
                        data-testid="crm-send-portal-msg-btn"
                        disabled={sendingPortalMessage}
                        onClick={() => {
                          const firstName = selectedClient.fullName.split(' ')[0] || 'Cliente';
                          const content =
                            portalMessageText.trim() ||
                            `Olá, ${firstName}! Obrigada pelo carinho e preferência. Sempre que precisar, seus recibos e horários ficam disponíveis aqui no seu Portal da Cliente. — Mariane Quintiliano Studio`;
                          setSendingPortalMessage(true);
                          setDetailError(null);
                          void sendStudioDirectMessageToClient(
                            {
                              clientId: selectedClient.id,
                              clientName: selectedClient.fullName,
                              kind: 'general_thank_you',
                              title: 'Mensagem do Studio Mariane Quintiliano',
                              message: content,
                              serviceName: 'Atendimento Studio',
                            },
                            sessionToken,
                          )
                            .then(() => {
                              setPortalMessageText('');
                              setPortalMessageNotice(
                                'Mensagem enviada direto para o Portal da Cliente (Mensagens e Recibos)!',
                              );
                            })
                            .catch((err) => {
                              setDetailError(
                                err instanceof Error
                                  ? err.message
                                  : 'Não foi possível enviar no Portal da Cliente.',
                              );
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

                  <div className="space-y-2">
                    <p className="text-[11px] font-semibold tracking-wider text-mq-gold uppercase">
                      WhatsApp Business & Instagram Direct (1 toque)
                    </p>
                    {whatsappTemplates.map((tpl) => (
                      <div
                        key={tpl.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-mq-border bg-mq-black p-3"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-semibold text-mq-white">
                            {tpl.label}
                          </p>
                          <p className="mt-0.5 text-[11px] text-mq-muted">
                            {tpl.description}
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {tpl.url ? (
                            <a
                              href={tpl.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              data-testid={`crm-whatsapp-${tpl.id}`}
                              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-mq-gold/55 bg-mq-charcoal px-3 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black whitespace-nowrap"
                            >
                              <MessageCircle size={14} aria-hidden="true" />
                              <span>WhatsApp</span>
                            </a>
                          ) : (
                            <span className="text-[11px] text-mq-muted">
                              Sem número
                            </span>
                          )}
                          <button
                            type="button"
                            data-testid={`crm-instagram-${tpl.id}`}
                            onClick={() => {
                              const decodedMsg = tpl.url
                                ? decodeURIComponent(tpl.url.split('text=')[1] ?? '')
                                : `Olá, ${selectedClient.fullName.split(' ')[0]}!`;
                              void navigator.clipboard
                                ?.writeText(decodedMsg)
                                .catch(() => undefined);
                              openExternalMessengerLink(
                                resolveInstagramDirectHref(undefined, 'inbox'),
                              );
                              setPortalMessageNotice(
                                `Mensagem copiada! Abrindo Instagram Direct (@${STUDIO_OFFICIAL_INSTAGRAM_HANDLE}).`,
                              );
                            }}
                            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-mq-border bg-mq-charcoal px-2.5 text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold hover:text-mq-gold whitespace-nowrap"
                          >
                            <Instagram size={13} aria-hidden="true" />
                            <span>Instagram</span>
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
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
            setCrmNotice(feedbackMessage);
          }
          void loadCrm(true);
        }}
      />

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
