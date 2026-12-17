import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Award,
  Check,
  CheckCircle2,
  Crown,
  Gift,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Tag,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { useAutoDismiss } from '../../hooks/useAutoDismiss';
import {
  deleteAdminPromotionalCampaign,
  fetchAdminLoyaltyAndPromotions,
  registerAdminLoyaltyRedemption,
  saveAdminLoyaltyConfig,
  saveAdminPromotionalCampaign,
  toggleAdminPromotionalCampaign,
} from '../../services/loyaltyAdminService';
import { formatPriceBRL } from '../../utils/catalog';
import {
  ADMIN_CLIENT_TIER_LABELS,
  AUDIENCE_MODE_LABELS,
  DEFAULT_LOYALTY_PROGRAM_CONFIG,
  isClientEligibleForAudience,
  type AdminClientLoyaltyMetrics,
  type AudienceMode,
  type CampaignDiscountType,
  type LoyaltyProgramConfig,
  type LoyaltyRedemptionRecord,
  type PromotionalCampaignRecord,
} from '../../utils/loyaltyCampaigns';
import { formatDateBR } from '../../utils/scheduling';
import { getSmartCacheEntry, setSmartCache } from '../../store/smartDataCache';
import { CardsGridSkeleton } from '../ui/ScreenSkeleton';

const ADMIN_LOYALTY_CACHE_KEY = 'admin:loyalty';
interface CachedAdminLoyaltyData {
  readonly config: LoyaltyProgramConfig;
  readonly campaigns: PromotionalCampaignRecord[];
  readonly redemptions: LoyaltyRedemptionRecord[];
  readonly clients: AdminClientLoyaltyMetrics[];
}

interface AdminLoyaltyPromotionsViewProps {
  readonly sessionToken?: string | null;
}

type LoyaltyTab = 'card' | 'campaigns' | 'redemptions';

interface CampaignFormState {
  id: string;
  title: string;
  description: string;
  couponCode: string;
  discountType: CampaignDiscountType;
  discountValue: string;
  benefitLabel: string;
  isActive: boolean;
  startsAt: string;
  endsAt: string;
  usageLimit: string;
  audienceMode: AudienceMode;
  vipMinCompletedAppointments: string;
  vipMinTotalSpent: string;
  allowedClientIds: string[];
}

const EMPTY_CAMPAIGN_FORM: CampaignFormState = {
  id: '',
  title: '',
  description: '',
  couponCode: '',
  discountType: 'percent',
  discountValue: '15',
  benefitLabel: '',
  isActive: true,
  startsAt: '',
  endsAt: '',
  usageLimit: '',
  audienceMode: 'all',
  vipMinCompletedAppointments: '3',
  vipMinTotalSpent: '300',
  allowedClientIds: [],
};

const TIER_BADGE_STYLES = {
  vip: 'border-mq-gold/60 bg-mq-gold/15 text-mq-gold',
  frequent: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
  regular: 'border-mq-border bg-mq-black text-mq-muted',
} as const;

export function AdminLoyaltyPromotionsView({
  sessionToken = null,
}: AdminLoyaltyPromotionsViewProps) {
  const initialCached = useMemo(
    () => getSmartCacheEntry<CachedAdminLoyaltyData>(ADMIN_LOYALTY_CACHE_KEY),
    [],
  );
  const [activeTab, setActiveTab] = useState<LoyaltyTab>('card');
  const [loading, setLoading] = useState(() => !initialCached);
  const [savingConfig, setSavingConfig] = useState(false);
  const [savingCampaign, setSavingCampaign] = useState(false);
  const [redeemingClientId, setRedeemingClientId] = useState<string | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [config, setConfig] = useState<LoyaltyProgramConfig>(
    () => initialCached?.data.config ?? DEFAULT_LOYALTY_PROGRAM_CONFIG,
  );
  const [campaigns, setCampaigns] = useState<PromotionalCampaignRecord[]>(
    () => initialCached?.data.campaigns ?? [],
  );
  const [redemptions, setRedemptions] = useState<LoyaltyRedemptionRecord[]>(
    () => initialCached?.data.redemptions ?? [],
  );
  const [clients, setClients] = useState<AdminClientLoyaltyMetrics[]>(
    () => initialCached?.data.clients ?? [],
  );

  // Filtros de seleção de clientes personalizados (Cartão)
  const [clientSearch, setClientSearch] = useState('');

  // Modal de criação/edição de campanha
  const [campaignModalOpen, setCampaignModalOpen] = useState(false);
  const [campaignForm, setCampaignForm] =
    useState<CampaignFormState>(EMPTY_CAMPAIGN_FORM);
  const [campaignClientSearch, setCampaignClientSearch] = useState('');

  useAutoDismiss(notice, () => setNotice(null), 4500);
  useAutoDismiss(error, () => setError(null), 6000);

  const loadAll = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const data = await fetchAdminLoyaltyAndPromotions(sessionToken);
      setConfig(data.config);
      setCampaigns(data.campaigns);
      setRedemptions(data.redemptions);
      setClients(data.clients);
      setSmartCache<CachedAdminLoyaltyData>(
        ADMIN_LOYALTY_CACHE_KEY,
        {
          config: data.config,
          campaigns: data.campaigns,
          redemptions: data.redemptions,
          clients: data.clients,
        },
        { realtimeTables: ['appointments', 'profiles'] },
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Não foi possível carregar o controle de fidelização e promoções.',
      );
    } finally {
      setLoading(false);
    }
  }, [sessionToken]);

  useEffect(() => {
    const cached = getSmartCacheEntry<CachedAdminLoyaltyData>(
      ADMIN_LOYALTY_CACHE_KEY,
    );
    if (cached && !cached.stale) {
      setLoading(false);
      return;
    }
    void loadAll(Boolean(cached));
  }, [loadAll]);

  const authorizedCardClientsCount = useMemo(() => {
    return clients.filter((c) =>
      isClientEligibleForAudience(
        {
          isActive: config.isEnabled,
          audienceMode: config.audienceMode,
          vipMinCompletedAppointments: config.vipMinCompletedAppointments,
          vipMinTotalSpent: config.vipMinTotalSpent,
          allowedClientIds: config.allowedClientIds,
        },
        {
          clientId: c.clientId,
          completedAppointments: c.completedAppointments,
          totalSpent: c.totalSpent,
        },
      ),
    ).length;
  }, [clients, config]);

  const filteredClientsForCard = useMemo(() => {
    const q = clientSearch.trim().toLowerCase();
    if (!q) return clients;
    return clients.filter(
      (c) =>
        c.fullName.toLowerCase().includes(q) ||
        c.phone.toLowerCase().includes(q) ||
        ADMIN_CLIENT_TIER_LABELS[c.tier].toLowerCase().includes(q),
    );
  }, [clients, clientSearch]);

  const filteredClientsForCampaign = useMemo(() => {
    const q = campaignClientSearch.trim().toLowerCase();
    if (!q) return clients;
    return clients.filter(
      (c) =>
        c.fullName.toLowerCase().includes(q) ||
        c.phone.toLowerCase().includes(q) ||
        ADMIN_CLIENT_TIER_LABELS[c.tier].toLowerCase().includes(q),
    );
  }, [clients, campaignClientSearch]);

  const clientsWithUnlockedReward = useMemo(() => {
    const req = Math.max(2, config.stampsRequired || 5);
    return clients
      .map((c) => {
        const earned = Math.floor(c.completedAppointments / req);
        const available = Math.max(0, earned - c.redeemedCount);
        const currentStamps = c.completedAppointments % req;
        return { ...c, availableRewards: available, currentStamps };
      })
      .sort(
        (a, b) =>
          b.availableRewards - a.availableRewards ||
          b.completedAppointments - a.completedAppointments,
      );
  }, [clients, config.stampsRequired]);

  const handleToggleMasterEnabled = (nextEnabled: boolean) => {
    setConfig((prev) => ({
      ...prev,
      isEnabled: nextEnabled,
      audienceMode: !nextEnabled
        ? 'disabled'
        : prev.audienceMode === 'disabled'
          ? 'all'
          : prev.audienceMode,
    }));
  };

  const handleSelectCardAudience = (mode: AudienceMode) => {
    setConfig((prev) => ({
      ...prev,
      isEnabled: mode !== 'disabled',
      audienceMode: mode,
    }));
  };

  const handleToggleCardAllowedClient = (clientId: string) => {
    setConfig((prev) => {
      const exists = prev.allowedClientIds.includes(clientId);
      const nextIds = exists
        ? prev.allowedClientIds.filter((id) => id !== clientId)
        : [...prev.allowedClientIds, clientId];
      return { ...prev, allowedClientIds: nextIds };
    });
  };

  const handleSaveLoyaltyConfig = async (event: FormEvent) => {
    event.preventDefault();
    setSavingConfig(true);
    setError(null);
    try {
      const saved = await saveAdminLoyaltyConfig(config, sessionToken);
      setConfig(saved);
      setNotice(
        saved.isEnabled
          ? 'Cartão Fidelidade Digital salvo e autorizado conforme o público definido.'
          : 'Cartão Fidelidade Digital desativado e ocultado para todos os clientes.',
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Erro ao salvar configuração do cartão fidelidade.',
      );
    } finally {
      setSavingConfig(false);
    }
  };

  const openNewCampaignModal = () => {
    setCampaignForm({
      ...EMPTY_CAMPAIGN_FORM,
      vipMinCompletedAppointments: String(config.vipMinCompletedAppointments),
      vipMinTotalSpent: String(config.vipMinTotalSpent),
    });
    setCampaignClientSearch('');
    setCampaignModalOpen(true);
  };

  const openEditCampaignModal = (camp: PromotionalCampaignRecord) => {
    setCampaignForm({
      id: camp.id,
      title: camp.title,
      description: camp.description,
      couponCode: camp.couponCode,
      discountType: camp.discountType,
      discountValue: String(camp.discountValue),
      benefitLabel: camp.benefitLabel,
      isActive: camp.isActive,
      startsAt: camp.startsAt ?? '',
      endsAt: camp.endsAt ?? '',
      usageLimit: camp.usageLimit !== null ? String(camp.usageLimit) : '',
      audienceMode: camp.audienceMode,
      vipMinCompletedAppointments: String(camp.vipMinCompletedAppointments),
      vipMinTotalSpent: String(camp.vipMinTotalSpent),
      allowedClientIds: [...camp.allowedClientIds],
    });
    setCampaignClientSearch('');
    setCampaignModalOpen(true);
  };

  const handleToggleCampaignClient = (clientId: string) => {
    setCampaignForm((prev) => {
      const exists = prev.allowedClientIds.includes(clientId);
      return {
        ...prev,
        allowedClientIds: exists
          ? prev.allowedClientIds.filter((id) => id !== clientId)
          : [...prev.allowedClientIds, clientId],
      };
    });
  };

  const handleSubmitCampaign = async (event: FormEvent) => {
    event.preventDefault();
    if (campaignForm.title.trim().length < 2) {
      setError('Informe um título para a campanha promocional.');
      return;
    }
    if (
      campaignForm.isActive &&
      campaignForm.audienceMode === 'custom' &&
      campaignForm.allowedClientIds.length === 0
    ) {
      setError(
        'Selecione pelo menos uma cliente ou altere o público-alvo da campanha.',
      );
      return;
    }

    setSavingCampaign(true);
    setError(null);
    try {
      const res = await saveAdminPromotionalCampaign(
        {
          id: campaignForm.id || undefined,
          title: campaignForm.title.trim(),
          description: campaignForm.description.trim(),
          couponCode: campaignForm.couponCode.trim().toUpperCase(),
          discountType: campaignForm.discountType,
          discountValue: Number(campaignForm.discountValue) || 0,
          benefitLabel: campaignForm.benefitLabel.trim(),
          isActive: campaignForm.isActive,
          startsAt: campaignForm.startsAt || null,
          endsAt: campaignForm.endsAt || null,
          usageLimit: campaignForm.usageLimit
            ? Math.max(1, Math.trunc(Number(campaignForm.usageLimit) || 1))
            : null,
          audienceMode: campaignForm.isActive
            ? campaignForm.audienceMode === 'disabled'
              ? 'all'
              : campaignForm.audienceMode
            : campaignForm.audienceMode,
          vipMinCompletedAppointments: Math.max(
            1,
            Math.trunc(Number(campaignForm.vipMinCompletedAppointments) || 3),
          ),
          vipMinTotalSpent: Math.max(
            0,
            Number(campaignForm.vipMinTotalSpent) || 0,
          ),
          allowedClientIds: campaignForm.allowedClientIds,
        },
        sessionToken,
      );
      setCampaigns(res.campaigns);
      setCampaignModalOpen(false);
      setNotice(
        campaignForm.id
          ? 'Campanha promocional atualizada com sucesso.'
          : 'Campanha promocional criada com sucesso.',
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Não foi possível salvar a campanha promocional.',
      );
    } finally {
      setSavingCampaign(false);
    }
  };

  const handleToggleCampaign = async (camp: PromotionalCampaignRecord) => {
    setError(null);
    try {
      const next = await toggleAdminPromotionalCampaign(
        camp.id,
        !camp.isActive,
        sessionToken,
      );
      setCampaigns(next);
      setNotice(
        !camp.isActive
          ? `Campanha "${camp.title}" autorizada e ativada.`
          : `Campanha "${camp.title}" pausada e oculta para os clientes.`,
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Erro ao atualizar campanha.',
      );
    }
  };

  const handleDeleteCampaign = async (camp: PromotionalCampaignRecord) => {
    setError(null);
    try {
      const next = await deleteAdminPromotionalCampaign(camp.id, sessionToken);
      setCampaigns(next);
      setNotice(`Campanha "${camp.title}" removida.`);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Erro ao remover campanha.',
      );
    }
  };

  const handleRegisterRedemption = async (client: AdminClientLoyaltyMetrics) => {
    setRedeemingClientId(client.clientId);
    setError(null);
    try {
      const res = await registerAdminLoyaltyRedemption(
        {
          clientId: client.clientId,
          clientName: client.fullName,
          rewardDescription: config.rewardDescription,
        },
        sessionToken,
      );
      setRedemptions(res.redemptions);
      setClients((prev) =>
        prev.map((c) =>
          c.clientId === client.clientId
            ? { ...c, redeemedCount: c.redeemedCount + 1 }
            : c,
        ),
      );
      setNotice(
        `Resgate validado para ${client.fullName} (voucher ${res.redemption.voucherCode}).`,
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Erro ao validar resgate.',
      );
    } finally {
      setRedeemingClientId(null);
    }
  };

  const activeCampaignsCount = campaigns.filter((c) => c.isActive).length;

  if (loading && clients.length === 0 && campaigns.length === 0) {
    return <CardsGridSkeleton cards={6} />;
  }

  return (
    <div
      data-testid="admin-loyalty-view"
      className="flex h-full min-h-0 w-full flex-col gap-3 overflow-hidden px-3 py-3 lg:px-6 lg:py-4"
    >
      {/* Cabeçalho fixo */}
      <header className="flex shrink-0 flex-col gap-2 rounded-xl border border-mq-border bg-mq-charcoal px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:px-4 sm:py-3">
        <div className="flex min-w-0 items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Award size={18} className="shrink-0 text-mq-gold" aria-hidden="true" />
              <h1 className="truncate font-display text-lg font-semibold text-mq-white lg:text-xl">
                Fidelização e Promoções
              </h1>
            </div>
            <p className="mt-0.5 text-xs text-mq-muted">
              Controle total de autorização, campanhas e segmentação VIP/personalizada
              (visível somente no painel administrativo).
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadAll()}
            disabled={loading}
            aria-label="Atualizar dados de fidelização"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-muted transition-colors hover:border-mq-gold/60 hover:text-mq-gold sm:hidden"
          >
            <RefreshCw
              size={14}
              className={loading ? 'animate-spin' : ''}
              aria-hidden="true"
            />
          </button>
        </div>

        <div className="flex items-center gap-2">
          <div
            role="tablist"
            aria-label="Seções de fidelização"
            className="grid w-full grid-cols-3 rounded-lg border border-mq-border bg-mq-black p-1 sm:inline-flex sm:w-auto"
          >
            <button
              type="button"
              role="tab"
              data-testid="loyalty-tab-card"
              aria-selected={activeTab === 'card'}
              onClick={() => setActiveTab('card')}
              className={`min-h-[34px] rounded-md px-2 text-[11px] font-semibold transition-colors whitespace-nowrap sm:px-3 sm:text-xs ${
                activeTab === 'card'
                  ? 'bg-mq-gold text-mq-black'
                  : 'text-mq-muted hover:text-mq-white'
              }`}
            >
              Cartão
            </button>
            <button
              type="button"
              role="tab"
              data-testid="loyalty-tab-campaigns"
              aria-selected={activeTab === 'campaigns'}
              onClick={() => setActiveTab('campaigns')}
              className={`min-h-[34px] rounded-md px-2 text-[11px] font-semibold transition-colors whitespace-nowrap sm:px-3 sm:text-xs ${
                activeTab === 'campaigns'
                  ? 'bg-mq-gold text-mq-black'
                  : 'text-mq-muted hover:text-mq-white'
              }`}
            >
              Promoções ({activeCampaignsCount}/{campaigns.length})
            </button>
            <button
              type="button"
              role="tab"
              data-testid="loyalty-tab-redemptions"
              aria-selected={activeTab === 'redemptions'}
              onClick={() => setActiveTab('redemptions')}
              className={`min-h-[34px] rounded-md px-2 text-[11px] font-semibold transition-colors whitespace-nowrap sm:px-3 sm:text-xs ${
                activeTab === 'redemptions'
                  ? 'bg-mq-gold text-mq-black'
                  : 'text-mq-muted hover:text-mq-white'
              }`}
            >
              Resgates ({redemptions.length})
            </button>
          </div>

          <button
            type="button"
            onClick={() => void loadAll()}
            disabled={loading}
            aria-label="Atualizar dados de fidelização"
            className="hidden h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-muted transition-colors hover:border-mq-gold/60 hover:text-mq-gold sm:inline-flex"
          >
            <RefreshCw
              size={14}
              className={loading ? 'animate-spin' : ''}
              aria-hidden="true"
            />
          </button>
        </div>
      </header>

      {/* Alertas */}
      {notice && (
        <div
          role="status"
          className="flex shrink-0 items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2 text-xs text-emerald-300"
        >
          <CheckCircle2 size={14} className="shrink-0" aria-hidden="true" />
          <span>{notice}</span>
        </div>
      )}
      {error && (
        <div
          role="alert"
          className="flex shrink-0 items-center gap-2 rounded-lg border border-red-500/40 bg-red-500/10 px-3.5 py-2 text-xs text-red-300"
        >
          <span>{error}</span>
        </div>
      )}

      {/* Conteúdo principal com scroll isolado */}
      <div className="min-h-0 flex-1 overflow-y-auto pr-0.5">
        {activeTab === 'card' && (
          <form
            onSubmit={handleSaveLoyaltyConfig}
            className="grid grid-cols-1 gap-3 pb-2 lg:grid-cols-12"
          >
            {/* Coluna esquerda: Autorização e Regras do Cartão */}
            <section className="flex flex-col gap-3 rounded-xl border border-mq-border bg-mq-charcoal p-4 lg:col-span-6">
              <div className="flex items-start justify-between gap-3 rounded-xl border border-mq-gold/30 bg-mq-black/70 p-3.5">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <Sparkles
                      size={15}
                      className="shrink-0 text-mq-gold"
                      aria-hidden="true"
                    />
                    <h2 className="text-sm font-semibold text-mq-white">
                      Autorizar exibição para clientes
                    </h2>
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-mq-muted">
                    Enquanto estiver desativado, nenhum cliente visualiza o
                    Cartão Fidelidade Digital no portal.
                  </p>
                </div>

                <button
                  type="button"
                  role="switch"
                  aria-checked={config.isEnabled}
                  data-testid="loyalty-enable-toggle"
                  onClick={() => handleToggleMasterEnabled(!config.isEnabled)}
                  className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition-colors ${
                    config.isEnabled
                      ? 'border-mq-gold bg-mq-gold'
                      : 'border-mq-border bg-mq-charcoal'
                  }`}
                >
                  <span
                    className={`inline-block h-5 w-5 transform rounded-full transition-transform ${
                      config.isEnabled
                        ? 'translate-x-6 bg-mq-black'
                        : 'translate-x-1 bg-mq-muted'
                    }`}
                  />
                </button>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <label className="flex flex-col gap-1 sm:col-span-2">
                  <span className="text-[11px] font-semibold tracking-wider text-mq-muted uppercase">
                    Título do Cartão (visível ao cliente)
                  </span>
                  <input
                    type="text"
                    value={config.title}
                    onChange={(e) =>
                      setConfig((prev) => ({ ...prev, title: e.target.value }))
                    }
                    maxLength={80}
                    className="min-h-[42px] rounded-lg border border-mq-border bg-mq-black px-3 text-sm text-mq-white outline-none focus:border-mq-gold"
                    placeholder="Cartão Fidelidade Digital"
                  />
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-semibold tracking-wider text-mq-muted uppercase">
                    Carimbos (2–20)
                  </span>
                  <input
                    type="number"
                    min={2}
                    max={20}
                    value={config.stampsRequired}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        stampsRequired: Math.max(
                          2,
                          Math.min(20, Number(e.target.value) || 5),
                        ),
                      }))
                    }
                    className="min-h-[42px] rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-sm text-mq-white outline-none focus:border-mq-gold"
                  />
                </label>
              </div>

              <label className="flex flex-col gap-1">
                <span className="text-[11px] font-semibold tracking-wider text-mq-muted uppercase">
                  Recompensa ao completar o cartão
                </span>
                <textarea
                  rows={2}
                  maxLength={200}
                  value={config.rewardDescription}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      rewardDescription: e.target.value,
                    }))
                  }
                  className="rounded-lg border border-mq-border bg-mq-black px-3 py-2 text-sm text-mq-white outline-none focus:border-mq-gold"
                  placeholder="Ex.: Hidratação de Cutículas Premium ou 15% OFF no próximo atendimento"
                />
              </label>

              {/* Resumo de alcance */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-mq-border bg-mq-black/60 px-3.5 py-2.5 text-xs">
                <span className="text-mq-muted">
                  Status atual:{' '}
                  <strong
                    className={
                      config.isEnabled ? 'text-emerald-300' : 'text-amber-300'
                    }
                  >
                    {config.isEnabled ? 'Autorizado' : 'Oculto para clientes'}
                  </strong>
                </span>
                <span className="font-mono text-mq-gold tabular-nums">
                  {authorizedCardClientsCount} de {clients.length} cliente(s)
                  elegíveis
                </span>
              </div>

              <div className="mt-auto flex justify-end pt-1">
                <button
                  type="submit"
                  data-testid="save-loyalty-config-btn"
                  disabled={savingConfig}
                  className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg bg-mq-gold px-5 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-60"
                >
                  <Check size={15} aria-hidden="true" />
                  <span>
                    {savingConfig
                      ? 'Salvando...'
                      : 'Salvar Configuração do Cartão'}
                  </span>
                </button>
              </div>
            </section>

            {/* Coluna direita: Segmentação de Público-Alvo (Exclusivo Admin) */}
            <section className="flex flex-col gap-3 rounded-xl border border-mq-border bg-mq-charcoal p-4 lg:col-span-6">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex items-center gap-1.5">
                    <Lock
                      size={14}
                      className="shrink-0 text-mq-gold"
                      aria-hidden="true"
                    />
                    <h2 className="text-sm font-semibold text-mq-white">
                      Controle de Público-Alvo (Exclusivo Admin)
                    </h2>
                  </div>
                  <p className="mt-0.5 text-[11px] text-mq-muted">
                    As classificações VIP, Frequente e seleção personalizada
                    jamais são exibidas ou informadas ao cliente.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {(
                  ['disabled', 'all', 'vip_frequent', 'custom'] as AudienceMode[]
                ).map((mode) => {
                  const selected = config.audienceMode === mode;
                  return (
                    <button
                      key={mode}
                      type="button"
                      data-testid={`loyalty-audience-${mode}`}
                      onClick={() => handleSelectCardAudience(mode)}
                      className={`flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-left transition-colors ${
                        selected
                          ? 'border-mq-gold bg-mq-gold/12 text-mq-white'
                          : 'border-mq-border bg-mq-black/70 text-mq-muted hover:border-mq-gold/40 hover:text-mq-white'
                      }`}
                    >
                      <span
                        className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                          selected
                            ? 'border-mq-gold bg-mq-gold text-mq-black'
                            : 'border-mq-border'
                        }`}
                      >
                        {selected && <Check size={10} aria-hidden="true" />}
                      </span>
                      <span className="text-xs font-medium leading-snug">
                        {AUDIENCE_MODE_LABELS[mode]}
                      </span>
                    </button>
                  );
                })}
              </div>

              {config.audienceMode === 'vip_frequent' && (
                <div className="rounded-lg border border-mq-gold/30 bg-mq-black/70 p-3">
                  <p className="flex items-center gap-1.5 text-[11px] font-semibold text-mq-gold uppercase">
                    <Crown size={13} aria-hidden="true" />
                    Critério interno de clientes VIP / mais frequentes
                  </p>
                  <div className="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <label className="flex flex-col gap-1">
                      <span className="text-[11px] text-mq-muted">
                        Mínimo de atendimentos concluídos
                      </span>
                      <input
                        type="number"
                        min={1}
                        max={100}
                        value={config.vipMinCompletedAppointments}
                        onChange={(e) =>
                          setConfig((prev) => ({
                            ...prev,
                            vipMinCompletedAppointments: Math.max(
                              1,
                              Number(e.target.value) || 1,
                            ),
                          }))
                        }
                        className="min-h-[38px] rounded-lg border border-mq-border bg-mq-charcoal px-3 font-mono text-xs text-mq-white outline-none focus:border-mq-gold"
                      />
                    </label>
                    <label className="flex flex-col gap-1">
                      <span className="text-[11px] text-mq-muted">
                        Ou valor gasto mínimo (R$)
                      </span>
                      <input
                        type="number"
                        min={0}
                        step="10"
                        value={config.vipMinTotalSpent}
                        onChange={(e) =>
                          setConfig((prev) => ({
                            ...prev,
                            vipMinTotalSpent: Math.max(
                              0,
                              Number(e.target.value) || 0,
                            ),
                          }))
                        }
                        className="min-h-[38px] rounded-lg border border-mq-border bg-mq-charcoal px-3 font-mono text-xs text-mq-white outline-none focus:border-mq-gold"
                      />
                    </label>
                  </div>
                </div>
              )}

              {/* Lista de clientes com classificação interna (permite selecionar em modo custom ou consultar elegibilidade em modo VIP) */}
              <div className="flex min-h-[210px] flex-1 flex-col gap-2 rounded-lg border border-mq-border bg-mq-black/70 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold tracking-wider text-mq-muted uppercase">
                    {config.audienceMode === 'custom'
                      ? `Selecionar clientes autorizadas (${config.allowedClientIds.length})`
                      : 'Classificação interna de clientes (somente Admin)'}
                  </span>
                  <div className="relative w-full sm:w-52">
                    <Search
                      size={13}
                      className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-mq-muted"
                      aria-hidden="true"
                    />
                    <input
                      type="text"
                      value={clientSearch}
                      onChange={(e) => setClientSearch(e.target.value)}
                      placeholder="Buscar cliente ou VIP..."
                      className="min-h-[34px] w-full rounded-md border border-mq-border bg-mq-charcoal pl-8 pr-2.5 text-xs text-mq-white outline-none focus:border-mq-gold"
                    />
                  </div>
                </div>

                <div className="max-h-[220px] space-y-1.5 overflow-y-auto pr-1">
                  {filteredClientsForCard.length === 0 ? (
                    <p className="py-6 text-center text-xs text-mq-muted">
                      Nenhuma cliente encontrada.
                    </p>
                  ) : (
                    filteredClientsForCard.map((client) => {
                      const isSelected = config.allowedClientIds.includes(
                        client.clientId,
                      );
                      const eligible = isClientEligibleForAudience(
                        {
                          isActive: config.isEnabled,
                          audienceMode: config.audienceMode,
                          vipMinCompletedAppointments:
                            config.vipMinCompletedAppointments,
                          vipMinTotalSpent: config.vipMinTotalSpent,
                          allowedClientIds: config.allowedClientIds,
                        },
                        {
                          clientId: client.clientId,
                          completedAppointments: client.completedAppointments,
                          totalSpent: client.totalSpent,
                        },
                      );

                      return (
                        <div
                          key={client.clientId}
                          onClick={
                            config.audienceMode === 'custom'
                              ? () =>
                                  handleToggleCardAllowedClient(client.clientId)
                              : undefined
                          }
                          className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-xs transition-colors ${
                            config.audienceMode === 'custom'
                              ? 'cursor-pointer'
                              : ''
                          } ${
                            isSelected && config.audienceMode === 'custom'
                              ? 'border-mq-gold/70 bg-mq-gold/10'
                              : 'border-mq-border/70 bg-mq-charcoal/70'
                          }`}
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            {config.audienceMode === 'custom' && (
                              <span
                                className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                                  isSelected
                                    ? 'border-mq-gold bg-mq-gold text-mq-black'
                                    : 'border-mq-border bg-mq-black'
                                }`}
                              >
                                {isSelected && (
                                  <Check size={11} aria-hidden="true" />
                                )}
                              </span>
                            )}
                            <div className="min-w-0">
                              <p className="truncate font-medium text-mq-white">
                                {client.fullName}
                              </p>
                              <p className="font-mono text-[10px] text-mq-muted tabular-nums">
                                {client.completedAppointments} atend. ·{' '}
                                {formatPriceBRL(client.totalSpent)}
                              </p>
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-1.5">
                            <span
                              className={`rounded-md border px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                                TIER_BADGE_STYLES[client.tier]
                              }`}
                            >
                              {ADMIN_CLIENT_TIER_LABELS[client.tier]}
                            </span>
                            {eligible && (
                              <span className="rounded-md bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                                Liberado
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </section>
          </form>
        )}

        {activeTab === 'campaigns' && (
          <div className="flex flex-col gap-3 pb-2">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-mq-border bg-mq-charcoal px-4 py-3">
              <div>
                <h2 className="text-sm font-semibold text-mq-white">
                  Campanhas Promocionais e Cupons
                </h2>
                <p className="text-xs text-mq-muted">
                  Somente campanhas ativas, vigentes e autorizadas aparecem no
                  portal das clientes selecionadas.
                </p>
              </div>
              <button
                type="button"
                data-testid="new-campaign-btn"
                onClick={openNewCampaignModal}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 whitespace-nowrap"
              >
                <Plus size={15} aria-hidden="true" />
                <span>Nova Campanha</span>
              </button>
            </div>

            {campaigns.length === 0 ? (
              <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-mq-border bg-mq-charcoal/50 px-6 py-12 text-center">
                <Tag
                  size={24}
                  className="text-mq-gold/70"
                  aria-hidden="true"
                />
                <p className="mt-3 text-sm font-semibold text-mq-white">
                  Nenhuma campanha promocional cadastrada
                </p>
                <p className="mt-1 max-w-md text-xs text-mq-muted">
                  Crie cupons de desconto ou brindes e defina exatamente para
                  quais clientes eles ficarão disponíveis (todos, VIP/frequentes
                  ou seleção personalizada).
                </p>
                <button
                  type="button"
                  onClick={openNewCampaignModal}
                  className="mt-4 inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black"
                >
                  <Plus size={14} aria-hidden="true" />
                  <span>Criar Primeira Campanha</span>
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {campaigns.map((camp) => {
                  const eligibleCount = clients.filter((c) =>
                    isClientEligibleForAudience(
                      {
                        isActive: camp.isActive,
                        audienceMode: camp.audienceMode,
                        vipMinCompletedAppointments:
                          camp.vipMinCompletedAppointments,
                        vipMinTotalSpent: camp.vipMinTotalSpent,
                        allowedClientIds: camp.allowedClientIds,
                      },
                      {
                        clientId: c.clientId,
                        completedAppointments: c.completedAppointments,
                        totalSpent: c.totalSpent,
                      },
                    ),
                  ).length;

                  return (
                    <article
                      key={camp.id}
                      data-testid={`campaign-card-${camp.id}`}
                      className="flex flex-col justify-between gap-3 rounded-xl border border-mq-border bg-mq-charcoal p-4"
                    >
                      <div className="space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <h3 className="truncate text-sm font-semibold text-mq-white">
                              {camp.title}
                            </h3>
                            <p className="mt-0.5 text-xs font-semibold text-mq-gold">
                              {camp.benefitLabel}
                            </p>
                          </div>
                          <span
                            className={`shrink-0 rounded-md border px-2 py-0.5 text-[10px] font-semibold uppercase ${
                              camp.isActive
                                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                                : 'border-mq-border bg-mq-black text-mq-muted'
                            }`}
                          >
                            {camp.isActive ? 'Ativa' : 'Pausada'}
                          </span>
                        </div>

                        {camp.description && (
                          <p className="text-xs leading-relaxed text-mq-muted">
                            {camp.description}
                          </p>
                        )}

                        <div className="flex flex-wrap items-center gap-2 text-[11px]">
                          {camp.couponCode && (
                            <span className="rounded-md border border-mq-gold/40 bg-mq-black px-2 py-0.5 font-mono font-semibold text-mq-gold">
                              Cupom: {camp.couponCode}
                            </span>
                          )}
                          <span className="inline-flex items-center gap-1 rounded-md border border-mq-border bg-mq-black px-2 py-0.5 text-mq-muted">
                            <Users size={11} aria-hidden="true" />
                            {AUDIENCE_MODE_LABELS[camp.audienceMode]} (
                            {eligibleCount})
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-3 font-mono text-[10px] text-mq-muted">
                          {camp.startsAt && (
                            <span>Início: {formatDateBR(camp.startsAt)}</span>
                          )}
                          {camp.endsAt && (
                            <span>Validade: {formatDateBR(camp.endsAt)}</span>
                          )}
                          {camp.usageLimit !== null && (
                            <span>
                              Usos: {camp.usedCount}/{camp.usageLimit}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-mq-border/70 pt-2.5">
                        <button
                          type="button"
                          onClick={() => void handleToggleCampaign(camp)}
                          className={`min-h-[34px] rounded-lg border px-3 text-xs font-semibold transition-colors ${
                            camp.isActive
                              ? 'border-amber-400/40 bg-amber-400/10 text-amber-200 hover:bg-amber-400/20'
                              : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                          }`}
                        >
                          {camp.isActive ? 'Pausar' : 'Autorizar e Ativar'}
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditCampaignModal(camp)}
                          aria-label={`Editar ${camp.title}`}
                          className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-mq-border bg-mq-black px-2.5 text-xs text-mq-white hover:border-mq-gold/60"
                        >
                          <Pencil size={12} aria-hidden="true" />
                          <span>Editar</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteCampaign(camp)}
                          aria-label={`Excluir ${camp.title}`}
                          className="inline-flex min-h-[34px] items-center justify-center rounded-lg border border-red-500/30 bg-red-500/10 px-2.5 text-xs text-red-300 hover:bg-red-500/20"
                        >
                          <Trash2 size={13} aria-hidden="true" />
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {activeTab === 'redemptions' && (
          <div className="grid grid-cols-1 gap-3 pb-2 lg:grid-cols-12">
            {/* Clientes e validação de resgate */}
            <section className="flex flex-col gap-2.5 rounded-xl border border-mq-border bg-mq-charcoal p-4 lg:col-span-6">
              <div>
                <h2 className="text-sm font-semibold text-mq-white">
                  Validação de Recompensas por Cliente
                </h2>
                <p className="text-xs text-mq-muted">
                  A cada {config.stampsRequired} atendimentos concluídos, a
                  cliente libera 1 recompensa para validação no estúdio.
                </p>
              </div>

              <div className="space-y-2">
                {clientsWithUnlockedReward.map((client) => (
                  <div
                    key={client.clientId}
                    className="flex items-center justify-between gap-2 rounded-lg border border-mq-border bg-mq-black/70 px-3 py-2.5"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <p className="truncate text-xs font-semibold text-mq-white">
                          {client.fullName}
                        </p>
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                            TIER_BADGE_STYLES[client.tier]
                          }`}
                        >
                          {ADMIN_CLIENT_TIER_LABELS[client.tier]}
                        </span>
                      </div>
                      <p className="mt-0.5 font-mono text-[11px] text-mq-muted tabular-nums">
                        {client.completedAppointments} concluídos ·{' '}
                        {client.currentStamps}/{config.stampsRequired} carimbos
                        · {client.redeemedCount} resgate(s)
                      </p>
                    </div>

                    <button
                      type="button"
                      disabled={redeemingClientId === client.clientId}
                      onClick={() => void handleRegisterRedemption(client)}
                      className={`inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-colors ${
                        client.availableRewards > 0
                          ? 'bg-mq-gold text-mq-black hover:opacity-90'
                          : 'border border-mq-border bg-mq-charcoal text-mq-muted hover:border-mq-gold/50 hover:text-mq-white'
                      }`}
                    >
                      <Gift size={13} aria-hidden="true" />
                      <span>
                        {redeemingClientId === client.clientId
                          ? 'Validando...'
                          : client.availableRewards > 0
                            ? `Validar (${client.availableRewards})`
                            : 'Registrar Resgate'}
                      </span>
                    </button>
                  </div>
                ))}
              </div>
            </section>

            {/* Histórico de resgates */}
            <section className="flex flex-col gap-2.5 rounded-xl border border-mq-border bg-mq-charcoal p-4 lg:col-span-6">
              <div>
                <h2 className="text-sm font-semibold text-mq-white">
                  Histórico de Resgates Validados
                </h2>
                <p className="text-xs text-mq-muted">
                  Registro permanente com código de voucher emitido pelo estúdio.
                </p>
              </div>

              {redemptions.length === 0 ? (
                <p className="py-10 text-center text-xs text-mq-muted">
                  Nenhum resgate validado até o momento.
                </p>
              ) : (
                <div className="space-y-2">
                  {redemptions.map((red) => (
                    <div
                      key={red.id}
                      className="rounded-lg border border-mq-border bg-mq-black/70 px-3 py-2.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-mq-white">
                          {red.clientName}
                        </span>
                        <span className="rounded border border-mq-gold/40 bg-mq-gold/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-mq-gold">
                          {red.voucherCode}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-mq-muted">
                        {red.rewardDescription}
                      </p>
                      <p className="mt-1 font-mono text-[10px] text-mq-muted/80">
                        {formatDateBR(red.redeemedAt.slice(0, 10))} ·{' '}
                        {red.stampsConsumed} carimbos
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}
      </div>

      {/* Modal de Criação / Edição de Campanha Promocional */}
      {campaignModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="campaign-modal-title"
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-0 backdrop-blur-xs sm:items-center sm:p-4"
        >
          <form
            onSubmit={handleSubmitCampaign}
            className="flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl border border-mq-gold/30 bg-mq-charcoal sm:rounded-2xl"
          >
            <div className="flex shrink-0 items-center justify-between border-b border-mq-border px-4 py-3">
              <div className="flex items-center gap-2">
                <Tag size={16} className="text-mq-gold" aria-hidden="true" />
                <h2
                  id="campaign-modal-title"
                  className="font-display text-base font-semibold text-mq-white"
                >
                  {campaignForm.id
                    ? 'Editar Campanha Promocional'
                    : 'Nova Campanha Promocional'}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setCampaignModalOpen(false)}
                aria-label="Fechar modal de campanha"
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-muted hover:text-mq-white"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1 sm:col-span-2">
                  <span className="text-[11px] font-semibold text-mq-muted uppercase">
                    Título da Campanha *
                  </span>
                  <input
                    type="text"
                    required
                    data-testid="campaign-title-input"
                    value={campaignForm.title}
                    onChange={(e) =>
                      setCampaignForm((prev) => ({
                        ...prev,
                        title: e.target.value,
                      }))
                    }
                    placeholder="Ex.: Semana Especial de Manutenção"
                    className="min-h-[40px] rounded-lg border border-mq-border bg-mq-black px-3 text-sm text-mq-white outline-none focus:border-mq-gold"
                  />
                </label>

                <label className="flex flex-col gap-1 sm:col-span-2">
                  <span className="text-[11px] font-semibold text-mq-muted uppercase">
                    Descrição (exibida ao cliente)
                  </span>
                  <textarea
                    rows={2}
                    value={campaignForm.description}
                    onChange={(e) =>
                      setCampaignForm((prev) => ({
                        ...prev,
                        description: e.target.value,
                      }))
                    }
                    placeholder="Detalhes da condição promocional..."
                    className="rounded-lg border border-mq-border bg-mq-black px-3 py-2 text-xs text-mq-white outline-none focus:border-mq-gold"
                  />
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-semibold text-mq-muted uppercase">
                    Código do Cupom (opcional)
                  </span>
                  <input
                    type="text"
                    data-testid="campaign-code-input"
                    value={campaignForm.couponCode}
                    onChange={(e) =>
                      setCampaignForm((prev) => ({
                        ...prev,
                        couponCode: e.target.value.toUpperCase(),
                      }))
                    }
                    placeholder="EX.: MARI15"
                    className="min-h-[40px] rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-gold uppercase outline-none focus:border-mq-gold"
                  />
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-semibold text-mq-muted uppercase">
                    Tipo de Benefício
                  </span>
                  <select
                    value={campaignForm.discountType}
                    onChange={(e) =>
                      setCampaignForm((prev) => ({
                        ...prev,
                        discountType: e.target.value as CampaignDiscountType,
                      }))
                    }
                    className="min-h-[40px] rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white outline-none focus:border-mq-gold"
                  >
                    <option value="percent">Desconto Percentual (%)</option>
                    <option value="fixed">Desconto em Reais (R$)</option>
                    <option value="gift">Brinde / Benefício Especial</option>
                  </select>
                </label>

                {campaignForm.discountType !== 'gift' && (
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] font-semibold text-mq-muted uppercase">
                      {campaignForm.discountType === 'percent'
                        ? 'Percentual (%)'
                        : 'Valor (R$)'}
                    </span>
                    <input
                      type="number"
                      min={0}
                      max={campaignForm.discountType === 'percent' ? 100 : 9999}
                      step="1"
                      value={campaignForm.discountValue}
                      onChange={(e) =>
                        setCampaignForm((prev) => ({
                          ...prev,
                          discountValue: e.target.value,
                        }))
                      }
                      className="min-h-[40px] rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-white outline-none focus:border-mq-gold"
                    />
                  </label>
                )}

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-semibold text-mq-muted uppercase">
                    Rótulo do Benefício (opcional)
                  </span>
                  <input
                    type="text"
                    value={campaignForm.benefitLabel}
                    onChange={(e) =>
                      setCampaignForm((prev) => ({
                        ...prev,
                        benefitLabel: e.target.value,
                      }))
                    }
                    placeholder="Ex.: 15% OFF ou Hidratação Cortesia"
                    className="min-h-[40px] rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white outline-none focus:border-mq-gold"
                  />
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-semibold text-mq-muted uppercase">
                    Data de Início (opcional)
                  </span>
                  <input
                    type="date"
                    value={campaignForm.startsAt}
                    onChange={(e) =>
                      setCampaignForm((prev) => ({
                        ...prev,
                        startsAt: e.target.value,
                      }))
                    }
                    className="min-h-[40px] rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-white outline-none focus:border-mq-gold"
                  />
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-semibold text-mq-muted uppercase">
                    Data de Validade (opcional)
                  </span>
                  <input
                    type="date"
                    value={campaignForm.endsAt}
                    onChange={(e) =>
                      setCampaignForm((prev) => ({
                        ...prev,
                        endsAt: e.target.value,
                      }))
                    }
                    className="min-h-[40px] rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-white outline-none focus:border-mq-gold"
                  />
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-semibold text-mq-muted uppercase">
                    Limite de Usos (opcional)
                  </span>
                  <input
                    type="number"
                    min={1}
                    value={campaignForm.usageLimit}
                    onChange={(e) =>
                      setCampaignForm((prev) => ({
                        ...prev,
                        usageLimit: e.target.value,
                      }))
                    }
                    placeholder="Ilimitado"
                    className="min-h-[40px] rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-white outline-none focus:border-mq-gold"
                  />
                </label>

                <div className="flex items-center justify-between rounded-lg border border-mq-border bg-mq-black px-3 py-2">
                  <span className="text-xs font-medium text-mq-white">
                    Autorizar exibição imediata
                  </span>
                  <input
                    type="checkbox"
                    checked={campaignForm.isActive}
                    onChange={(e) =>
                      setCampaignForm((prev) => ({
                        ...prev,
                        isActive: e.target.checked,
                      }))
                    }
                    className="h-4 w-4 accent-[#D4AF55]"
                  />
                </div>
              </div>

              {/* Público-Alvo da Campanha (Exclusivo Admin) */}
              <div className="space-y-2 rounded-xl border border-mq-gold/30 bg-mq-black/70 p-3">
                <p className="flex items-center gap-1.5 text-[11px] font-semibold text-mq-gold uppercase">
                  <Lock size={12} aria-hidden="true" />
                  Para quem autorizar esta campanha (Exclusivo Admin)
                </p>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  {(['all', 'vip_frequent', 'custom'] as AudienceMode[]).map(
                    (mode) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() =>
                          setCampaignForm((prev) => ({
                            ...prev,
                            audienceMode: mode,
                          }))
                        }
                        className={`rounded-lg border px-2.5 py-2 text-left text-xs font-medium transition-colors ${
                          campaignForm.audienceMode === mode
                            ? 'border-mq-gold bg-mq-gold/15 text-mq-white'
                            : 'border-mq-border bg-mq-charcoal text-mq-muted hover:text-mq-white'
                        }`}
                      >
                        {AUDIENCE_MODE_LABELS[mode]}
                      </button>
                    ),
                  )}
                </div>

                {campaignForm.audienceMode === 'vip_frequent' && (
                  <div className="grid grid-cols-1 gap-2 pt-1 sm:grid-cols-2">
                    <label className="flex flex-col gap-1">
                      <span className="text-[10px] text-mq-muted">
                        Mínimo de atendimentos concluídos
                      </span>
                      <input
                        type="number"
                        min={1}
                        value={campaignForm.vipMinCompletedAppointments}
                        onChange={(e) =>
                          setCampaignForm((prev) => ({
                            ...prev,
                            vipMinCompletedAppointments: e.target.value,
                          }))
                        }
                        className="min-h-[36px] rounded-md border border-mq-border bg-mq-charcoal px-2.5 font-mono text-xs text-mq-white"
                      />
                    </label>
                    <label className="flex flex-col gap-1">
                      <span className="text-[10px] text-mq-muted">
                        Ou valor gasto mínimo (R$)
                      </span>
                      <input
                        type="number"
                        min={0}
                        value={campaignForm.vipMinTotalSpent}
                        onChange={(e) =>
                          setCampaignForm((prev) => ({
                            ...prev,
                            vipMinTotalSpent: e.target.value,
                          }))
                        }
                        className="min-h-[36px] rounded-md border border-mq-border bg-mq-charcoal px-2.5 font-mono text-xs text-mq-white"
                      />
                    </label>
                  </div>
                )}

                {campaignForm.audienceMode === 'custom' && (
                  <div className="space-y-2 pt-1">
                    <input
                      type="text"
                      value={campaignClientSearch}
                      onChange={(e) => setCampaignClientSearch(e.target.value)}
                      placeholder="Buscar cliente para selecionar..."
                      className="min-h-[34px] w-full rounded-md border border-mq-border bg-mq-charcoal px-2.5 text-xs text-mq-white outline-none focus:border-mq-gold"
                    />
                    <div className="max-h-[150px] space-y-1 overflow-y-auto pr-1">
                      {filteredClientsForCampaign.map((client) => {
                        const checked = campaignForm.allowedClientIds.includes(
                          client.clientId,
                        );
                        return (
                          <button
                            key={client.clientId}
                            type="button"
                            onClick={() =>
                              handleToggleCampaignClient(client.clientId)
                            }
                            className={`flex w-full items-center justify-between rounded-md border px-2.5 py-1.5 text-left text-xs ${
                              checked
                                ? 'border-mq-gold bg-mq-gold/10 text-mq-white'
                                : 'border-mq-border bg-mq-charcoal text-mq-muted'
                            }`}
                          >
                            <span className="truncate">{client.fullName}</span>
                            <span className="ml-2 shrink-0 text-[10px] text-mq-gold">
                              {ADMIN_CLIENT_TIER_LABELS[client.tier]} ·{' '}
                              {client.completedAppointments}x
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="flex shrink-0 items-center justify-end gap-2 border-t border-mq-border px-4 py-3">
              <button
                type="button"
                onClick={() => setCampaignModalOpen(false)}
                className="min-h-[40px] rounded-lg border border-mq-border bg-mq-black px-4 text-xs font-semibold text-mq-muted hover:text-mq-white"
              >
                Cancelar
              </button>
              <button
                type="submit"
                data-testid="save-campaign-btn"
                disabled={savingCampaign}
                className="min-h-[40px] rounded-lg bg-mq-gold px-5 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-60"
              >
                {savingCampaign ? 'Salvando...' : 'Salvar Campanha'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
