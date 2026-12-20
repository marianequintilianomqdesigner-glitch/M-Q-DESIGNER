import { useEffect, useMemo, useState } from 'react';
import {
  Archive,
  Award,
  BellRing,
  HelpCircle,
  Lock,
  Smartphone,
  Sparkles,
  User,
  type LucideIcon,
} from 'lucide-react';
import { useClientExperienceConfig } from '../../hooks/useClientExperienceConfig';
import { useIosPwaDetector } from '../../hooks/useIosPwaDetector';
import { usePWAInstall } from '../../hooks/usePWAInstall';
import { useSmartQuery } from '../../hooks/useSmartQuery';
import type { AuthenticatedUserSummary } from '../../layouts/MobileShell';
import { ArchivesPage } from '../../pages/ArchivesPage';
import { fetchMyLoyaltySummaryRpc } from '../../services/clientExperienceService';
import { isLoyaltyVisibleInClientSettings } from '../../utils/clientExperienceConfig';
import type { LoyaltyProgressSummary } from '../../utils/loyaltyPrivacy';
import { AccountProfileView } from '../account/AccountProfileView';
import type { ActiveTermsVersion } from '../auth/TermsModal';
import { DeviceNotificationsCard } from '../common/DeviceNotificationsCard';
import { HelpCenterView } from '../help/HelpCenterView';
import { IosPwaChoiceModal } from '../pwa/IosPwaChoiceModal';
import { PWAInstallButton } from '../pwa/PWAInstallButton';
import { PwaInstallBar } from '../pwa/PwaInstallBar';
import { LoyaltyStampCard } from './LoyaltyStampCard';

export type ClientSettingsTabId =
  | 'conta'
  | 'alertas'
  | 'fidelidade'
  | 'privacidade'
  | 'arquivos'
  | 'aplicativo'
  | 'ajuda';

interface ClientSettingsHubProps {
  readonly user: AuthenticatedUserSummary;
  readonly terms: ActiveTermsVersion;
  readonly termsLoading: boolean;
  readonly initialTab?: ClientSettingsTabId;
  readonly focusArchiveId?: string | null;
  readonly onConsumeFocusArchiveId?: () => void;
  readonly onOpenReservations?: () => void;
  readonly onSignOut: () => void;
}

interface ClientSettingsTabOption {
  readonly id: ClientSettingsTabId;
  readonly label: string;
  readonly shortLabel: string;
  readonly icon: LucideIcon;
}

const BASE_CLIENT_SETTINGS_TABS: readonly ClientSettingsTabOption[] = [
  { id: 'conta', label: 'Minha Conta', shortLabel: 'Conta', icon: User },
  {
    id: 'alertas',
    label: 'Alertas Push',
    shortLabel: 'Alertas',
    icon: BellRing,
  },
  {
    id: 'privacidade',
    label: 'Privacidade e LGPD',
    shortLabel: 'LGPD',
    icon: Lock,
  },
  {
    id: 'arquivos',
    label: 'Meus Arquivos',
    shortLabel: 'Arquivos',
    icon: Archive,
  },
  {
    id: 'aplicativo',
    label: 'Aplicativo (PWA)',
    shortLabel: 'App',
    icon: Smartphone,
  },
  {
    id: 'ajuda',
    label: 'Central de Ajuda',
    shortLabel: 'Ajuda',
    icon: HelpCircle,
  },
];

export function ClientSettingsHub({
  user,
  terms,
  termsLoading,
  initialTab = 'conta',
  focusArchiveId = null,
  onConsumeFocusArchiveId,
  onOpenReservations,
  onSignOut,
}: ClientSettingsHubProps) {
  const [activeTab, setActiveTab] = useState<ClientSettingsTabId>(initialTab);
  const { isInstalled, isIOS } = usePWAInstall();
  const iosPwa = useIosPwaDetector({ autoOpenOnIosBrowser: false });
  const { config: experienceConfig } = useClientExperienceConfig();

  const loyaltyQuery = useSmartQuery(
    `client:loyalty:${user.id}`,
    fetchMyLoyaltySummaryRpc,
    {
      enabled: experienceConfig.loyalty_config.is_authorized_for_clients,
      realtimeTables: ['loyalty_transactions', 'client_experience_config'],
    },
  );

  const canShowLoyaltyTab = isLoyaltyVisibleInClientSettings(
    experienceConfig,
    loyaltyQuery.data?.authorized,
  );

  const visibleTabs = useMemo(() => {
    if (!canShowLoyaltyTab) return BASE_CLIENT_SETTINGS_TABS;
    return [
      BASE_CLIENT_SETTINGS_TABS[0],
      BASE_CLIENT_SETTINGS_TABS[1],
      {
        id: 'fidelidade' as const,
        label: 'Fidelidade',
        shortLabel: 'Fidelidade',
        icon: Award,
      },
      ...BASE_CLIENT_SETTINGS_TABS.slice(2),
    ];
  }, [canShowLoyaltyTab]);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (activeTab === 'fidelidade' && !canShowLoyaltyTab) {
      setActiveTab('conta');
    }
  }, [activeTab, canShowLoyaltyTab]);

  const settingsLoyaltyProgress = useMemo<LoyaltyProgressSummary>(() => {
    const target = Math.max(
      2,
      loyaltyQuery.data?.targetAppointments ??
        experienceConfig.loyalty_config.target_appointments,
    );
    const current = Math.max(0, loyaltyQuery.data?.currentCyclePoints ?? 0);
    const availableRewards = Math.max(0, loyaltyQuery.data?.availableRewards ?? 0);
    const hasReward = availableRewards > 0 || current >= target;
    const remaining = Math.max(0, target - current);
    const historyEntries = loyaltyQuery.data?.history ?? [];

    return {
      completedCount: loyaltyQuery.data?.totalPoints ?? current,
      rewardsUnlocked: availableRewards,
      stampsRequired: target,
      currentStamps: Math.min(target, current),
      remainingForNextReward: hasReward ? 0 : remaining,
      hasAvailableReward: hasReward,
      rewardTitle: experienceConfig.loyalty_config.reward_description,
      rewardVoucherCode: hasReward
        ? `MQ-VIP-${user.id.slice(0, 6).toUpperCase()}`
        : null,
      slots: Array.from({ length: target }).map((_, idx) => {
        const slotIndex = idx + 1;
        const filled = slotIndex <= Math.min(target, current);
        const hist = historyEntries[idx];
        return {
          index: slotIndex,
          filled,
          appointmentId: null,
          earnedDate:
            filled && hist?.createdAt ? hist.createdAt.slice(0, 10) : null,
          serviceName: filled
            ? hist?.notes || 'Atendimento concluído'
            : null,
        };
      }),
    };
  }, [experienceConfig.loyalty_config, loyaltyQuery.data, user.id]);

  return (
    <div
      data-testid="client-settings-hub"
      className="flex h-full min-h-0 w-full max-w-full flex-1 flex-col gap-3 overflow-hidden bg-mq-black p-3 sm:p-4 lg:p-5"
    >
      {/* Cabeçalho com abas limpas da Central de Configurações da Cliente */}
      <div className="flex shrink-0 flex-col gap-2.5 rounded-xl border border-mq-border bg-mq-charcoal px-3.5 py-3 sm:px-4">
        <div className="min-w-0">
          <h1 className="truncate font-display text-base font-semibold text-mq-white sm:text-lg">
            Configurações
          </h1>
        </div>

        <div
          role="tablist"
          aria-label="Seções de configurações da cliente"
          className="flex items-center gap-1.5 overflow-x-auto pb-0.5"
        >
          {visibleTabs.map((tab) => {
            const Icon = tab.icon;
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                data-testid={`client-settings-tab-${tab.id}`}
                aria-selected={selected}
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg border px-3 text-xs font-semibold transition-colors whitespace-nowrap ${
                  selected
                    ? 'border-mq-gold bg-mq-gold text-mq-black'
                    : 'border-mq-border bg-mq-black text-mq-muted hover:border-mq-gold/50 hover:text-mq-white'
                }`}
              >
                <Icon size={14} className="shrink-0" aria-hidden="true" />
                <span className="hidden sm:inline">{tab.label}</span>
                <span className="sm:hidden">{tab.shortLabel}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Área de conteúdo com rolagem interna isolada */}
      <div className="flex min-h-0 w-full max-w-full flex-1 flex-col overflow-hidden">
        {activeTab === 'conta' && (
          <AccountProfileView
            user={user}
            terms={terms}
            termsLoading={termsLoading}
            embeddedSection="profile"
            onSignOut={onSignOut}
            onOpenReservations={onOpenReservations}
          />
        )}

        {activeTab === 'alertas' && (
          <div className="mq-scroll-isolated min-h-0 flex-1 overflow-y-auto overflow-x-hidden pr-0.5">
            <DeviceNotificationsCard userId={user.id} isStaff={false} />
          </div>
        )}

        {activeTab === 'fidelidade' && canShowLoyaltyTab && (
          <div className="mq-scroll-isolated min-h-0 flex-1 overflow-y-auto overflow-x-hidden pr-0.5">
            <LoyaltyStampCard
              progress={settingsLoyaltyProgress}
              experienceConfig={experienceConfig.loyalty_config}
              history={loyaltyQuery.data?.history ?? []}
            />
          </div>
        )}

        {activeTab === 'privacidade' && (
          <AccountProfileView
            user={user}
            terms={terms}
            termsLoading={termsLoading}
            embeddedSection="privacy"
            onSignOut={onSignOut}
          />
        )}

        {activeTab === 'arquivos' && (
          <ArchivesPage
            isStaff={false}
            initialFocusArchiveId={focusArchiveId}
            onConsumeFocusArchiveId={onConsumeFocusArchiveId}
          />
        )}

        {activeTab === 'aplicativo' && (
          <div
            data-testid="client-settings-pwa-panel"
            className="mq-scroll-isolated flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overflow-x-hidden pr-0.5"
          >
            <div className="rounded-xl border border-mq-border bg-mq-charcoal p-4 sm:p-5">
              <div className="flex items-start gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-mq-gold/50 bg-mq-gold/10 text-mq-gold">
                  <Smartphone size={18} aria-hidden="true" />
                </span>
                <div className="min-w-0 flex-1">
                  <h2 className="font-display text-base font-semibold text-mq-white">
                    Aplicativo na Tela de Início (PWA)
                  </h2>
                  <p className="mt-1 text-xs leading-relaxed text-mq-muted">
                    Instale o aplicativo Mariane Quintiliano no seu celular para abrir em tela cheia, acompanhar horários em um toque e receber lembretes instantâneos por Push.
                  </p>
                </div>
              </div>

              <div className="mt-4 rounded-lg border border-mq-border bg-mq-black px-3.5 py-3">
                <p className="text-[11px] font-semibold text-mq-gold">
                  Status no dispositivo atual
                </p>
                <p className="mt-1 text-xs text-mq-white">
                  {isInstalled
                    ? 'Aplicativo já instalado e em execução no modo tela cheia.'
                    : isIOS
                      ? 'Navegador Safari/iOS detectado. Siga o guia ilustrado de 3 passos para adicionar à Tela de Início e ativar Push.'
                      : 'Pronto para instalação rápida no Android ou computador.'}
                </p>
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-2.5">
                <PWAInstallButton compact />

                <button
                  type="button"
                  data-testid="client-settings-ios-guide-btn"
                  onClick={() => iosPwa.openModal()}
                  className="inline-flex min-h-[40px] items-center justify-center gap-2 rounded-lg border border-mq-gold/50 bg-mq-black px-3.5 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold/10"
                >
                  <Sparkles size={14} aria-hidden="true" />
                  <span>Ver Guia de Instalação iPhone (iOS)</span>
                </button>
              </div>

              <div className="mt-4">
                <PwaInstallBar variant="card" />
              </div>
            </div>
          </div>
        )}

        {activeTab === 'ajuda' && <HelpCenterView scope="client" />}
      </div>

      <IosPwaChoiceModal
        open={iosPwa.modalOpen}
        initialStep="guide"
        onClose={() => iosPwa.closeModal()}
        onChooseChannel={async (channel) => {
          await iosPwa.chooseChannel(channel);
        }}
      />
    </div>
  );
}
