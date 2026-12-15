import { useEffect, useState } from 'react';
import {
  Archive,
  BarChart3,
  BellRing,
  Bot,
  DatabaseBackup,
  ShieldCheck,
  SlidersHorizontal,
  Users,
  type LucideIcon,
} from 'lucide-react';
import type { AuthenticatedUserSummary } from '../../layouts/MobileShell';
import { ArchivesPage } from '../../pages/ArchivesPage';
import type { ActiveTermsVersion } from '../auth/TermsModal';
import { AccountProfileView } from '../account/AccountProfileView';
import { DeviceNotificationsCard } from '../common/DeviceNotificationsCard';
import { AdminGmailPushBotPanel } from './AdminGmailPushBotPanel';
import { AdminInvitesManager } from './AdminInvitesManager';
import { AdminReportsView } from './AdminReportsView';
import { AdminScheduleSettingsManager } from './AdminScheduleSettingsManager';

export type AdminSettingsTabId =
  | 'conta'
  | 'robo'
  | 'equipe'
  | 'arquivos'
  | 'relatorios'
  | 'horarios'
  | 'alertas'
  | 'backup';

interface AdminSettingsHubProps {
  readonly user: AuthenticatedUserSummary;
  readonly terms: ActiveTermsVersion;
  readonly termsLoading: boolean;
  readonly adminSessionToken?: string | null;
  readonly initialTab?: AdminSettingsTabId;
  readonly focusArchiveId?: string | null;
  readonly onConsumeFocusArchiveId?: () => void;
  readonly onSignOut: () => void;
}

interface SettingsTabOption {
  readonly id: AdminSettingsTabId;
  readonly label: string;
  readonly shortLabel: string;
  readonly icon: LucideIcon;
}

const ADMIN_SETTINGS_TABS: readonly SettingsTabOption[] = [
  { id: 'conta', label: 'Conta', shortLabel: 'Conta', icon: ShieldCheck },
  {
    id: 'robo',
    label: 'Robô Gmail e Push PWA',
    shortLabel: 'Robô',
    icon: Bot,
  },
  { id: 'equipe', label: 'Equipe', shortLabel: 'Equipe', icon: Users },
  { id: 'arquivos', label: 'Arquivos', shortLabel: 'Arquivos', icon: Archive },
  {
    id: 'relatorios',
    label: 'Relatórios',
    shortLabel: 'Relatórios',
    icon: BarChart3,
  },
  {
    id: 'horarios',
    label: 'Horários e Regras',
    shortLabel: 'Horários',
    icon: SlidersHorizontal,
  },
  { id: 'alertas', label: 'Alertas', shortLabel: 'Alertas', icon: BellRing },
];

export function AdminSettingsHub({
  user,
  terms,
  termsLoading,
  adminSessionToken = null,
  initialTab = 'conta',
  focusArchiveId = null,
  onConsumeFocusArchiveId,
  onSignOut,
}: AdminSettingsHubProps) {
  const [activeTab, setActiveTab] = useState<AdminSettingsTabId>(initialTab);
  const isOwner = user.role === 'owner';

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  return (
    <div
      data-testid="admin-settings-hub"
      className="flex h-full min-h-0 w-full max-w-full flex-1 flex-col gap-3 overflow-hidden bg-mq-black p-3 sm:p-4 lg:p-5"
    >
      {/* Barra superior limpa com abas das 7 seções de Configurações */}
      <div className="flex shrink-0 flex-col gap-2.5 rounded-xl border border-mq-border bg-mq-charcoal px-3.5 py-3 sm:px-4">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h1 className="truncate font-display text-base font-semibold text-mq-white sm:text-lg">
              Central de Configurações
            </h1>
            <p className="mt-0.5 truncate text-[11px] text-mq-muted">
              Conta, Robô Gmail e Push PWA, Equipe, Arquivos, Relatórios, Horários e Alertas.
            </p>
          </div>
          {isOwner && activeTab !== 'backup' && (
            <button
              type="button"
              data-testid="admin-settings-open-backup-btn"
              onClick={() => setActiveTab('backup')}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-mq-gold/45 bg-mq-black px-2.5 text-[11px] font-semibold text-mq-gold transition-colors hover:bg-mq-gold/10 whitespace-nowrap"
            >
              <DatabaseBackup size={13} aria-hidden="true" />
              <span className="hidden sm:inline">Backup e LGPD</span>
              <span className="sm:hidden">Backup</span>
            </button>
          )}
        </div>

        <div
          role="tablist"
          aria-label="Módulos de configurações administrativas"
          className="flex items-center gap-1.5 overflow-x-auto pb-0.5"
        >
          {ADMIN_SETTINGS_TABS.map((tab) => {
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
            onOpenTeamInvites={
              isOwner ? () => setActiveTab('equipe') : undefined
            }
            onOpenBackup={isOwner ? () => setActiveTab('backup') : undefined}
          />
        )}

        {activeTab === 'backup' && (
          <AccountProfileView
            user={user}
            terms={terms}
            termsLoading={termsLoading}
            adminSessionToken={adminSessionToken}
            embeddedSection="privacy"
            onSignOut={onSignOut}
          />
        )}

        {activeTab === 'robo' && (
          <AdminGmailPushBotPanel sessionToken={adminSessionToken} />
        )}

        {activeTab === 'equipe' && (
          <AdminInvitesManager
            admin={{
              id: user.id,
              role: isOwner ? 'owner' : 'admin',
              fullName: user.fullName,
              email: user.email,
            }}
            sessionToken={adminSessionToken}
          />
        )}

        {activeTab === 'arquivos' && (
          <ArchivesPage
            isStaff
            sessionToken={adminSessionToken}
            initialFocusArchiveId={focusArchiveId}
            onConsumeFocusArchiveId={onConsumeFocusArchiveId}
          />
        )}

        {activeTab === 'relatorios' && (
          <AdminReportsView sessionToken={adminSessionToken} />
        )}

        {activeTab === 'horarios' && (
          <AdminScheduleSettingsManager
            sessionToken={adminSessionToken}
            hideBotTab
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
      </div>
    </div>
  );
}
