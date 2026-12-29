import { useEffect, useState } from 'react';
import {
  Archive,
  BellRing,
  Bot,
  CalendarDays,
  DatabaseBackup,
  FileSignature,
  HelpCircle,
  LayoutDashboard,
  ShieldCheck,
  Sparkles,
  type LucideIcon,
} from 'lucide-react';
import type { AuthenticatedUserSummary } from '../../layouts/MobileShell';
import { ArchivesPage } from '../../pages/ArchivesPage';
import type { ArchiveCategory } from '../../services/archivesService';
import {
  canManageAdminTeam,
  hasAdminPermission,
} from '../../utils/adminPermissions';
import type { ActiveTermsVersion } from '../auth/TermsModal';
import { AccountProfileView } from '../account/AccountProfileView';
import { DeviceNotificationsCard } from '../common/DeviceNotificationsCard';
import { HelpCenterView } from '../help/HelpCenterView';
import { canViewCopyrightContract } from '../../utils/copyrightContract';
import { AdminBackupCenter } from './AdminBackupCenter';
import { AdminClientDashboardConfigPage } from './AdminClientDashboardConfigPage';
import { AdminGmailPushBotPanel } from './AdminGmailPushBotPanel';
import { AdminWorkingDaysPanel } from './AdminWorkingDaysPanel';
import { CommemorativeDatesCenter } from './CommemorativeDatesCenter';
import { CopyrightContractTab } from './CopyrightContractTab';

export type AdminSettingsTabId =
  | 'conta'
  | 'dashboard'
  | 'robo'
  | 'arquivos'
  | 'alertas'
  | 'backup'
  | 'dias_atendimento'
  | 'comemorativas'
  | 'direitos_autorais'
  | 'ajuda';

interface AdminSettingsHubProps {
  readonly user: AuthenticatedUserSummary;
  readonly terms: ActiveTermsVersion;
  readonly termsLoading: boolean;
  readonly adminSessionToken?: string | null;
  readonly initialTab?: AdminSettingsTabId;
  readonly initialArchiveCategory?: ArchiveCategory | null;
  readonly onConsumeInitialArchiveCategory?: () => void;
  readonly focusArchiveId?: string | null;
  readonly onConsumeFocusArchiveId?: () => void;
  readonly autoOpenCopyrightSign?: boolean;
  readonly onConsumeAutoOpenCopyrightSign?: () => void;
  readonly onOpenTeam?: () => void;
  readonly onSignOut: () => void;
}

interface SettingsTabOption {
  readonly id: AdminSettingsTabId;
  readonly label: string;
  readonly shortLabel: string;
  readonly icon: LucideIcon;
  readonly ownerOnly?: boolean;
}

const ADMIN_SETTINGS_TABS: readonly SettingsTabOption[] = [
  { id: 'conta', label: 'Conta', shortLabel: 'Conta', icon: ShieldCheck },
  {
    id: 'dashboard',
    label: 'Dashboard',
    shortLabel: 'Dashboard',
    icon: LayoutDashboard,
  },
  {
    id: 'robo',
    label: 'Robô Gmail e Push PWA',
    shortLabel: 'Robô',
    icon: Bot,
  },
  { id: 'arquivos', label: 'Arquivos', shortLabel: 'Arquivos', icon: Archive },
  { id: 'alertas', label: 'Alertas', shortLabel: 'Alertas', icon: BellRing },
  {
    id: 'backup',
    label: 'Backup',
    shortLabel: 'Backup',
    icon: DatabaseBackup,
  },
  {
    id: 'dias_atendimento',
    label: 'Dias de Atendimento',
    shortLabel: 'Dias',
    icon: CalendarDays,
  },
  {
    id: 'comemorativas',
    label: 'Datas Comemorativas',
    shortLabel: 'Comemorativas',
    icon: Sparkles,
  },
  {
    id: 'direitos_autorais',
    label: 'Direitos Autorais',
    shortLabel: 'Direitos',
    icon: FileSignature,
  },
  {
    id: 'ajuda',
    label: 'Central de Ajuda',
    shortLabel: 'Ajuda',
    icon: HelpCircle,
  },
];

export function AdminSettingsHub({
  user,
  terms,
  termsLoading,
  adminSessionToken = null,
  initialTab = 'conta',
  initialArchiveCategory = null,
  onConsumeInitialArchiveCategory,
  focusArchiveId = null,
  onConsumeFocusArchiveId,
  autoOpenCopyrightSign = false,
  onConsumeAutoOpenCopyrightSign,
  onOpenTeam,
  onSignOut,
}: AdminSettingsHubProps) {
  const [activeTab, setActiveTab] = useState<AdminSettingsTabId>(initialTab);
  const isOwner = user.role === 'owner';
  const canAccessBackup = hasAdminPermission(user, 'backup');
  const canAccessCommemoratives = hasAdminPermission(user, 'settings_team');
  const canAccessWorkingDays = hasAdminPermission(user, 'settings_team');
  const canAccessCopyrightContract = canViewCopyrightContract(user);
  const canManageTeam = canManageAdminTeam(user);

  const visibleTabs = ADMIN_SETTINGS_TABS.filter((tab) => {
    if (tab.ownerOnly && !isOwner) return false;
    if (tab.id === 'backup' && !canAccessBackup) return false;
    if (tab.id === 'dias_atendimento' && !canAccessWorkingDays) return false;
    if (tab.id === 'comemorativas' && !canAccessCommemoratives) return false;
    if (tab.id === 'direitos_autorais' && !canAccessCopyrightContract) {
      return false;
    }
    return true;
  });

  useEffect(() => {
    if (
      (initialTab === 'backup' && !canAccessBackup) ||
      (initialTab === 'dias_atendimento' && !canAccessWorkingDays) ||
      (initialTab === 'comemorativas' && !canAccessCommemoratives) ||
      (initialTab === 'direitos_autorais' && !canAccessCopyrightContract)
    ) {
      setActiveTab('conta');
    } else {
      setActiveTab(initialTab);
    }
  }, [
    initialTab,
    canAccessBackup,
    canAccessWorkingDays,
    canAccessCommemoratives,
    canAccessCopyrightContract,
  ]);

  useEffect(() => {
    if (activeTab === 'direitos_autorais' && !canAccessCopyrightContract) {
      setActiveTab('conta');
    }
  }, [activeTab, canAccessCopyrightContract]);

  return (
    <div
      data-testid="admin-settings-hub"
      className="flex h-full min-h-0 w-full max-w-full flex-1 flex-col gap-3 overflow-hidden bg-mq-black p-3 sm:p-4 lg:p-5"
    >
      {/* Barra superior limpa com abas exclusivas de Configurações (Conta, Robô, Arquivos, Alertas, Backup) */}
      <div className="flex shrink-0 flex-col gap-2.5 rounded-xl border border-mq-border bg-mq-charcoal px-3.5 py-3 sm:px-4">
        <div className="min-w-0">
          <h1 className="truncate font-display text-base font-semibold text-mq-white sm:text-lg">
            Central de Configurações
          </h1>
        </div>

        <div
          role="tablist"
          aria-label="Módulos de configurações administrativas"
          className="flex flex-wrap items-center gap-1.5"
        >
          {visibleTabs.map((tab) => {
            const Icon = tab.icon;
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                data-testid={`admin-settings-tab-${tab.id}`}
                aria-selected={selected}
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex h-8.5 items-center justify-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold transition-colors whitespace-nowrap sm:h-9 sm:px-3 ${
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

      {/* Área de conteúdo isolada em 100dvh */}
      <div className="flex min-h-0 w-full max-w-full flex-1 flex-col overflow-hidden">
        {activeTab === 'conta' && (
          <AccountProfileView
            user={user}
            terms={terms}
            termsLoading={termsLoading}
            adminSessionToken={adminSessionToken}
            embeddedSection="profile"
            onSignOut={onSignOut}
            onOpenTeamInvites={canManageTeam ? onOpenTeam : undefined}
            onOpenBackup={
              canAccessBackup ? () => setActiveTab('backup') : undefined
            }
          />
        )}

        {activeTab === 'backup' && canAccessBackup && (
          <AdminBackupCenter
            user={user}
            adminSessionToken={adminSessionToken}
          />
        )}

        {activeTab === 'dashboard' && <AdminClientDashboardConfigPage />}

        {activeTab === 'dias_atendimento' && canAccessWorkingDays && (
          <div className="mq-scroll-isolated min-h-0 flex-1 overflow-y-auto overflow-x-hidden pr-0.5">
            <AdminWorkingDaysPanel />
          </div>
        )}

        {activeTab === 'comemorativas' && canAccessCommemoratives && (
          <div className="mq-scroll-isolated min-h-0 flex-1 overflow-y-auto overflow-x-hidden pr-0.5">
            <CommemorativeDatesCenter />
          </div>
        )}

        {activeTab === 'robo' && (
          <AdminGmailPushBotPanel
            sessionToken={adminSessionToken}
            userRole={user.role}
          />
        )}

        {activeTab === 'arquivos' && (
          <ArchivesPage
            isStaff
            sessionToken={adminSessionToken}
            initialCategory={initialArchiveCategory}
            onConsumeInitialCategory={onConsumeInitialArchiveCategory}
            initialFocusArchiveId={focusArchiveId}
            onConsumeFocusArchiveId={onConsumeFocusArchiveId}
          />
        )}

        {activeTab === 'alertas' && (
          <div className="mq-scroll-isolated min-h-0 flex-1 overflow-y-auto overflow-x-hidden pr-0.5">
            <DeviceNotificationsCard
              userId={user.id}
              isStaff
              adminSessionToken={adminSessionToken}
            />
          </div>
        )}

        {activeTab === 'direitos_autorais' && canAccessCopyrightContract && (
          <div className="mq-scroll-isolated min-h-0 flex-1 overflow-y-auto overflow-x-hidden pr-0.5">
            <CopyrightContractTab
              user={user}
              autoOpenSignModal={autoOpenCopyrightSign}
              onConsumeAutoOpenSignModal={onConsumeAutoOpenCopyrightSign}
            />
          </div>
        )}

        {activeTab === 'ajuda' && <HelpCenterView scope="admin" />}
      </div>
    </div>
  );
}
