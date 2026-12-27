import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { CalendarClock, LogIn, ShieldAlert, Sparkles, User } from 'lucide-react';
import type { AuthenticatedUserSummary } from '../../layouts/MobileShell';
import type { NotificationsPageFilters } from '../../pages/NotificationsPage';
import { getDefaultSlotForRole } from '../../routes/slots';
import type { AppNavId } from '../../types/layout';
import {
  canAccessAdminSlot,
  canManageAdminTeam,
  hasAdminPermission,
} from '../../utils/adminPermissions';
import type {
  CatalogServiceItem,
  PendingBookingIntent,
} from '../../utils/catalog';
import type { BookingDeepLinkParams } from '../../utils/retentionAndClosing';
import type { ArchiveCategory } from '../../services/archivesService';
import { getWelcomeLabel } from '../../utils/genderLabels';
import { isStaffRole } from '../../utils/scheduling';
import type { ActiveTermsVersion } from '../auth/TermsModal';
import { BrandLogo } from '../brand/BrandLogo';
import { PublicServicesShowcase } from '../catalog/PublicServicesShowcase';
import { PwaInstallBar } from '../pwa/PwaInstallBar';
import {
  AgendaSkeleton,
  CardsGridSkeleton,
  CatalogServicesSkeleton,
  ClientPendenciesSkeleton,
  ClientsCrmSkeleton,
  DashboardSkeleton,
  FinanceCashSkeleton,
  MessagesSkeleton,
  SettingsAccountSkeleton,
  TableListSkeleton,
} from '../ui/ScreenSkeleton';
import { useClientPendenciesCount } from '../../hooks/useClientPendenciesCount';
import { AdminActivePendenciesBanner } from '../admin/AdminActivePendenciesBanner';
import { AdminDashboardView } from '../admin/AdminDashboardView';
import type { AdminSettingsTabId } from '../admin/AdminSettingsHub';
import { ClientDashboardView } from '../client/ClientDashboardView';
import type { AdminPendenciesSummary } from '../../utils/adminPendencies';
import { canViewCopyrightContract } from '../../utils/copyrightContract';

const NotificationDetailPage = lazy(() =>
  import('../../pages/NotificationDetailPage').then((m) => ({
    default: m.NotificationDetailPage,
  })),
);
const NotificationsPage = lazy(() =>
  import('../../pages/NotificationsPage').then((m) => ({
    default: m.NotificationsPage,
  })),
);
const AdminAppointmentsManager = lazy(() =>
  import('../admin/AdminAppointmentsManager').then((m) => ({
    default: m.AdminAppointmentsManager,
  })),
);
const AdminCashFlowView = lazy(() =>
  import('../admin/AdminCashFlowView').then((m) => ({
    default: m.AdminCashFlowView,
  })),
);
const AdminCrmView = lazy(() =>
  import('../admin/AdminCrmView').then((m) => ({ default: m.AdminCrmView })),
);
const AdminInventoryView = lazy(() =>
  import('../admin/AdminInventoryView').then((m) => ({
    default: m.AdminInventoryView,
  })),
);
const AdminLoyaltyPage = lazy(() =>
  import('../admin/AdminLoyaltyPage').then((m) => ({
    default: m.AdminLoyaltyPage,
  })),
);
const AdminReviewsView = lazy(() =>
  import('../admin/AdminReviewsView').then((m) => ({
    default: m.AdminReviewsView,
  })),
);
const AdminGoalsView = lazy(() =>
  import('../admin/AdminGoalsView').then((m) => ({
    default: m.AdminGoalsView,
  })),
);
const AdminServicesManager = lazy(() =>
  import('../admin/AdminServicesManager').then((m) => ({
    default: m.AdminServicesManager,
  })),
);
const AdminReportsView = lazy(() =>
  import('../admin/AdminReportsView').then((m) => ({
    default: m.AdminReportsView,
  })),
);
const AdminScheduleSettingsManager = lazy(() =>
  import('../admin/AdminScheduleSettingsManager').then((m) => ({
    default: m.AdminScheduleSettingsManager,
  })),
);
const AdminInvitesManager = lazy(() =>
  import('../admin/AdminInvitesManager').then((m) => ({
    default: m.AdminInvitesManager,
  })),
);
const ClientAppointmentsView = lazy(() =>
  import('../client/ClientAppointmentsView').then((m) => ({
    default: m.ClientAppointmentsView,
  })),
);
const ClientBookingView = lazy(() =>
  import('../client/ClientBookingView').then((m) => ({
    default: m.ClientBookingView,
  })),
);
const ClientHistoryView = lazy(() =>
  import('../client/ClientHistoryView').then((m) => ({
    default: m.ClientHistoryView,
  })),
);
const ClientPendenciesPage = lazy(() =>
  import('../../pages/ClientPendenciesPage').then((m) => ({
    default: m.ClientPendenciesPage,
  })),
);
const AdminSettingsHub = lazy(() =>
  import('../admin/AdminSettingsHub').then((m) => ({
    default: m.AdminSettingsHub,
  })),
);
const ClientSettingsHub = lazy(() =>
  import('../client/ClientSettingsHub').then((m) => ({
    default: m.ClientSettingsHub,
  })),
);
const ClientMessagesReceiptsView = lazy(() =>
  import('../client/ClientMessagesReceiptsView').then((m) => ({
    default: m.ClientMessagesReceiptsView,
  })),
);
const AdminMessagesCenter = lazy(() =>
  import('../messages/AdminMessagesCenter').then((m) => ({
    default: m.AdminMessagesCenter,
  })),
);
const ClientMessagesCenter = lazy(() =>
  import('../messages/ClientMessagesCenter').then((m) => ({
    default: m.ClientMessagesCenter,
  })),
);

const INITIAL_NOTIFICATIONS_FILTERS: NotificationsPageFilters = {
  filter: 'all',
  category: 'all',
  search: '',
};

function resolveSkeletonForSlot(
  slotId: AppNavId,
  activeNotificationId?: string | null,
): ReactNode {
  if (activeNotificationId || slotId === 'notificacoes') {
    return <TableListSkeleton rows={6} />;
  }
  switch (slotId) {
    case 'admin-dashboard':
    case 'inicio':
      return <DashboardSkeleton />;
    case 'admin-agenda':
    case 'agendar':
    case 'reservas':
      return <AgendaSkeleton />;
    case 'pendencias':
      return <ClientPendenciesSkeleton />;
    case 'historico':
      return <TableListSkeleton rows={6} />;
    case 'admin-crm':
      return <ClientsCrmSkeleton />;
    case 'admin-caixa':
    case 'pagamentos':
      return <FinanceCashSkeleton />;
    case 'admin-servicos':
    case 'servicos':
      return <CatalogServicesSkeleton />;
    case 'mensagens':
      return <MessagesSkeleton />;
    case 'perfil':
    case 'arquivos':
    case 'admin-horarios':
      return <SettingsAccountSkeleton />;
    case 'admin-metas':
    case 'admin-fidelizacao':
    case 'admin-avaliacoes':
      return <CardsGridSkeleton cards={6} />;
    case 'admin-relatorios':
    case 'admin-estoque':
    case 'admin-equipe':
    default:
      return <TableListSkeleton rows={6} />;
  }
}

function ModuleSuspense({
  slotId,
  activeNotificationId,
  children,
}: {
  readonly slotId: AppNavId;
  readonly activeNotificationId?: string | null;
  readonly children: ReactNode;
}) {
  return (
    <Suspense
      fallback={resolveSkeletonForSlot(slotId, activeNotificationId)}
    >
      {children}
    </Suspense>
  );
}

interface CleanModuleCanvasProps {
  readonly activeSlotId: AppNavId;
  readonly activeNotificationId?: string | null;
  readonly notificationBackLabel?: string;
  readonly focusArchiveId?: string | null;
  readonly focusConversationId?: string | null;
  readonly focusChatClientId?: string | null;
  readonly user: AuthenticatedUserSummary | null;
  readonly adminSessionToken?: string | null;
  readonly terms: ActiveTermsVersion;
  readonly termsLoading: boolean;
  readonly selectedBookingIntent: PendingBookingIntent | null;
  readonly bookingDeepLink?: BookingDeepLinkParams | null;
  readonly focusConfirmAppointmentId?: string | null;
  readonly onConsumeBookingDeepLink?: () => void;
  readonly onConsumeFocusConfirmAppointmentId?: () => void;
  readonly onBookService: (service: CatalogServiceItem) => void;
  readonly onNavigateSlot: (slotId: AppNavId) => void;
  readonly onOpenNotificationDetail?: (notificationId: string) => void;
  readonly onCloseNotificationDetail?: () => void;
  readonly onOpenArchiveRecord?: (archiveId?: string | null) => void;
  readonly onOpenConversation?: (params: {
    readonly conversationId?: string | null;
    readonly clientId?: string | null;
  }) => void;
  readonly onConsumeFocusArchiveId?: () => void;
  readonly onClearBookingIntent: () => void;
  readonly onOpenAuth: (initialTab?: 'login' | 'signup') => void;
  readonly onSignOut: () => void;
  readonly openPendenciesCount?: number;
  readonly pendenciesSummary?: AdminPendenciesSummary | null;
  readonly onOpenPendencies?: () => void;
  readonly initialSettingsTab?: AdminSettingsTabId | null;
  readonly onConsumeInitialSettingsTab?: () => void;
  readonly autoOpenCopyrightSign?: boolean;
  readonly onConsumeAutoOpenCopyrightSign?: () => void;
  readonly onOpenCopyrightContractSign?: (options?: {
    readonly autoOpenSignModal?: boolean;
  }) => void;
}

export function CleanModuleCanvas({
  activeSlotId,
  activeNotificationId = null,
  notificationBackLabel = 'Voltar',
  focusArchiveId = null,
  focusConversationId = null,
  focusChatClientId = null,
  user,
  adminSessionToken = null,
  terms,
  termsLoading,
  selectedBookingIntent,
  bookingDeepLink = null,
  focusConfirmAppointmentId = null,
  onConsumeBookingDeepLink,
  onConsumeFocusConfirmAppointmentId,
  onBookService,
  onNavigateSlot,
  onOpenNotificationDetail,
  onCloseNotificationDetail,
  onOpenArchiveRecord,
  onOpenConversation,
  onConsumeFocusArchiveId,
  onClearBookingIntent,
  onOpenAuth,
  onSignOut,
  openPendenciesCount = 0,
  pendenciesSummary = null,
  onOpenPendencies,
  initialSettingsTab = null,
  onConsumeInitialSettingsTab,
  autoOpenCopyrightSign = false,
  onConsumeAutoOpenCopyrightSign,
  onOpenCopyrightContractSign,
}: CleanModuleCanvasProps) {
  const [appointmentsRefreshKey, setAppointmentsRefreshKey] = useState(0);
  const [notificationsFilters, setNotificationsFilters] =
    useState<NotificationsPageFilters>(INITIAL_NOTIFICATIONS_FILTERS);
  const [pendingSettingsTab, setPendingSettingsTab] =
    useState<AdminSettingsTabId | null>(initialSettingsTab);
  const [pendingArchiveCategory, setPendingArchiveCategory] =
    useState<ArchiveCategory | null>(null);
  const staff = user ? isStaffRole(user.role) : false;
  const openClientPendenciesCount = useClientPendenciesCount(user);

  useEffect(() => {
    if (initialSettingsTab) {
      setPendingSettingsTab(initialSettingsTab);
      onConsumeInitialSettingsTab?.();
    }
  }, [initialSettingsTab, onConsumeInitialSettingsTab]);

  useEffect(() => {
    if (activeSlotId !== 'perfil' && pendingSettingsTab !== null) {
      setPendingSettingsTab(null);
    }
    if (
      activeSlotId !== 'arquivos' &&
      activeSlotId !== 'perfil' &&
      pendingArchiveCategory !== null
    ) {
      setPendingArchiveCategory(null);
    }
  }, [activeSlotId, pendingSettingsTab, pendingArchiveCategory]);

  const renderSlotContent = (): ReactNode => {
    // Tela dedicada de Detalhe da Notificação (preserva filtros e contexto anterior)
    if (user && activeNotificationId) {
      return (
        <NotificationDetailPage
          isStaff={staff}
          sessionToken={adminSessionToken}
          notificationId={activeNotificationId}
          backLabel={notificationBackLabel}
          onBack={() => {
            if (onCloseNotificationDetail) {
              onCloseNotificationDetail();
            } else {
              onNavigateSlot('notificacoes');
            }
          }}
          onNavigateSlot={(targetSlot) => {
            onCloseNotificationDetail?.();
            onNavigateSlot(targetSlot);
          }}
          onOpenArchiveRecord={(archiveId) => {
            if (onOpenArchiveRecord) {
              onOpenArchiveRecord(archiveId);
            } else {
              onCloseNotificationDetail?.();
              onNavigateSlot('arquivos');
            }
          }}
          onOpenConversation={(conversationId) => {
            if (onOpenConversation) {
              onOpenConversation({ conversationId });
            } else {
              onCloseNotificationDetail?.();
              onNavigateSlot('mensagens');
            }
          }}
        />
      );
    }

  // Bloqueio RBAC de rota para administradores com acesso personalizado
  if (staff && user && !canAccessAdminSlot(user, activeSlotId)) {
    const firstAllowedSlot = getDefaultSlotForRole(user.role, {
      accessLevel: user.adminAccessLevel ?? null,
      permissions: user.adminPermissions ?? null,
    });
    return (
      <div
        data-testid="admin-rbac-denied-card"
        className="flex h-full min-h-0 flex-1 items-center justify-center p-4"
      >
        <div className="max-w-sm rounded-xl border border-mq-gold/40 bg-mq-charcoal p-6 text-center shadow-xl">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl border border-mq-gold/45 bg-mq-gold/10 text-mq-gold">
            <ShieldAlert size={22} aria-hidden="true" />
          </div>
          <h2 className="mt-3 text-base font-semibold text-mq-white">
            Você não possui permissão para acessar este módulo
          </h2>
          <p className="mt-1.5 text-xs leading-relaxed text-mq-muted">
            Solicite ao Proprietário a liberação deste módulo no controle de
            acessos da equipe.
          </p>
          <button
            type="button"
            onClick={() => onNavigateSlot(firstAllowedSlot)}
            className="mt-4 inline-flex h-10 items-center justify-center rounded-lg bg-mq-gold px-5 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90"
          >
            Ir para área liberada
          </button>
        </div>
      </div>
    );
  }

  // Tela completa de Notificações (Admin e Cliente, 100dvh)
  if (user && activeSlotId === 'notificacoes') {
    const canSeePendencies = staff && hasAdminPermission(user, 'pendencies');
    return (
      <NotificationsPage
        isStaff={staff}
        sessionToken={adminSessionToken}
        filters={notificationsFilters}
        onFiltersChange={setNotificationsFilters}
        openPendenciesCount={canSeePendencies ? openPendenciesCount : 0}
        onOpenPendencies={canSeePendencies ? onOpenPendencies : undefined}
        onOpenDetail={(notificationId) => {
          onOpenNotificationDetail?.(notificationId);
        }}
      />
    );
  }

  // Tela de Arquivos: abre diretamente na aba Arquivos dentro da Central de Configurações
  if (user && activeSlotId === 'arquivos') {
    if (staff) {
      return (
        <AdminSettingsHub
          user={user}
          terms={terms}
          termsLoading={termsLoading}
          adminSessionToken={adminSessionToken}
          initialTab="arquivos"
          initialArchiveCategory={pendingArchiveCategory}
          onConsumeInitialArchiveCategory={() => setPendingArchiveCategory(null)}
          focusArchiveId={focusArchiveId}
          onConsumeFocusArchiveId={onConsumeFocusArchiveId}
          onOpenTeam={
            canManageAdminTeam(user)
              ? () => onNavigateSlot('admin-equipe')
              : undefined
          }
          onSignOut={onSignOut}
        />
      );
    }
    return (
      <ClientSettingsHub
        user={user}
        terms={terms}
        termsLoading={termsLoading}
        initialTab="arquivos"
        focusArchiveId={focusArchiveId}
        onConsumeFocusArchiveId={onConsumeFocusArchiveId}
        onOpenReservations={() => onNavigateSlot('reservas')}
        onSignOut={onSignOut}
      />
    );
  }

  // Módulos Administrativos (acessíveis apenas para role owner | admin)
  if (staff && user) {
    if (activeSlotId === 'admin-dashboard') {
      return (
        <AdminDashboardView
          sessionToken={adminSessionToken}
          userRole={user.role}
          userFullName={user.fullName}
          userAccessLevel={user.adminAccessLevel ?? null}
          userPermissions={user.adminPermissions ?? null}
          openPendenciesCount={
            hasAdminPermission(user, 'pendencies') ? openPendenciesCount : 0
          }
          onOpenPendencies={
            hasAdminPermission(user, 'pendencies')
              ? onOpenPendencies
              : undefined
          }
          onNavigateSlot={onNavigateSlot}
          onOpenArchiveRecord={onOpenArchiveRecord}
          onOpenConversation={onOpenConversation}
          onOpenBotDiagnostics={() => {
            setPendingSettingsTab('robo');
            onNavigateSlot('perfil');
          }}
        />
      );
    }

    if (activeSlotId === 'admin-agenda') {
      return (
        <AdminAppointmentsManager
          sessionToken={adminSessionToken}
          openPendenciesCount={openPendenciesCount}
          onOpenPendencies={onOpenPendencies}
        />
      );
    }

    if (activeSlotId === 'admin-crm') {
      return (
        <AdminCrmView
          sessionToken={adminSessionToken}
          onOpenConversation={onOpenConversation}
        />
      );
    }

    if (activeSlotId === 'mensagens') {
      return (
        <AdminMessagesCenter
          sessionToken={adminSessionToken}
          adminId={user.id}
          adminName={user.fullName}
          initialConversationId={focusConversationId}
          initialClientId={focusChatClientId}
        />
      );
    }

    if (activeSlotId === 'admin-caixa') {
      return (
        <AdminCashFlowView
          sessionToken={adminSessionToken}
          onOpenCopyrightContractSign={onOpenCopyrightContractSign}
        />
      );
    }

    if (activeSlotId === 'admin-relatorios') {
      return <AdminReportsView sessionToken={adminSessionToken} />;
    }

    if (activeSlotId === 'admin-estoque') {
      return (
        <AdminInventoryView
          sessionToken={adminSessionToken}
          actorName={user.fullName}
        />
      );
    }

    if (activeSlotId === 'admin-fidelizacao') {
      return <AdminLoyaltyPage sessionToken={adminSessionToken} />;
    }

    if (activeSlotId === 'admin-avaliacoes') {
      return <AdminReviewsView sessionToken={adminSessionToken} />;
    }

    if (activeSlotId === 'admin-metas') {
      return <AdminGoalsView sessionToken={adminSessionToken} />;
    }

    if (activeSlotId === 'admin-servicos') {
      return <AdminServicesManager sessionToken={adminSessionToken} />;
    }

    if (activeSlotId === 'admin-horarios') {
      return (
        <AdminScheduleSettingsManager
          sessionToken={adminSessionToken}
          hideBotTab
        />
      );
    }

    if (activeSlotId === 'admin-equipe') {
      return (
        <AdminInvitesManager
          admin={{
            id: user.id,
            role: user.role === 'owner' ? 'owner' : 'admin',
            fullName: user.fullName,
            email: user.email,
            accessLevel: user.adminAccessLevel ?? null,
            permissions: user.adminPermissions ?? null,
          }}
          sessionToken={adminSessionToken}
          onOpenArchivedInvites={() => {
            setPendingArchiveCategory('admin_invites');
            onNavigateSlot('arquivos');
          }}
        />
      );
    }
  }

  // Tela Início: Dashboard do Cliente (autenticada) ou boas-vindas
  if (activeSlotId === 'inicio') {
    if (user && !staff) {
      return (
        <ClientDashboardView
          clientName={user.fullName}
          openClientPendenciesCount={openClientPendenciesCount}
          onNavigateSlot={onNavigateSlot}
          onBookService={onBookService}
        />
      );
    }

    return (
      <div className="flex h-full min-h-0 flex-1 flex-col items-center justify-center overflow-hidden px-6 text-center">
        <BrandLogo size="xl" />

        <h1 className="mt-6 text-3xl font-semibold tracking-wide text-mq-white sm:text-4xl">
          Mariane Quintiliano
        </h1>
        <p className="mt-1.5 text-xs font-medium tracking-[0.26em] text-mq-gold uppercase">
          Nail Designer
        </p>

        <div className="mt-8 flex flex-col items-center gap-3 sm:flex-row">
          {user ? (
            <div className="flex flex-col items-center gap-4">
              <p className="text-sm text-mq-muted">
                {getWelcomeLabel(user)},{' '}
                <span className="font-medium text-mq-white">
                  {user.fullName}
                </span>
                .
              </p>
              <button
                type="button"
                onClick={() =>
                  onNavigateSlot(staff ? 'admin-dashboard' : 'servicos')
                }
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-mq-gold px-7 text-sm font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 whitespace-nowrap"
              >
                {staff ? (
                  <CalendarClock size={16} aria-hidden="true" />
                ) : (
                  <Sparkles size={16} aria-hidden="true" />
                )}
                <span>
                  {staff ? 'Abrir painel executivo' : 'Explorar serviços'}
                </span>
              </button>
            </div>
          ) : (
            <>
              <button
                type="button"
                onClick={() => onOpenAuth('login')}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-mq-gold px-7 text-sm font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 whitespace-nowrap shrink-0"
              >
                <LogIn size={16} aria-hidden="true" />
                <span>Entrar</span>
              </button>
              <button
                type="button"
                onClick={() => onOpenAuth('signup')}
                className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-mq-gold/50 px-7 text-sm font-semibold text-mq-gold transition-colors duration-150 hover:bg-mq-gold/10 whitespace-nowrap shrink-0"
              >
                Criar conta
              </button>
            </>
          )}
        </div>

        <div className="mt-6 flex w-full justify-center">
          <PwaInstallBar variant="card" />
        </div>
      </div>
    );
  }

  // Tela Serviços (Vitrine de Serviços para Cliente)
  if (activeSlotId === 'servicos') {
    return <PublicServicesShowcase onBookService={onBookService} />;
  }

  // Tela Agendar (Fluxo completo de reserva em 3 passos para Cliente)
  if (activeSlotId === 'agendar') {
    return (
      <ClientBookingView
        clientName={user?.fullName}
        selectedBookingIntent={selectedBookingIntent}
        bookingDeepLink={bookingDeepLink}
        onConsumeBookingDeepLink={onConsumeBookingDeepLink}
        onClearBookingIntent={onClearBookingIntent}
        onBookingConfirmed={() =>
          setAppointmentsRefreshKey((prev) => prev + 1)
        }
        onOpenServices={() => onNavigateSlot('servicos')}
        onOpenReservations={() => onNavigateSlot('reservas')}
      />
    );
  }

  // Tela Reservas (Meus Agendamentos, Reservas e Preços da Cliente)
  if (activeSlotId === 'reservas') {
    return (
      <ClientAppointmentsView
        clientName={user?.fullName}
        refreshKey={appointmentsRefreshKey}
        focusConfirmAppointmentId={focusConfirmAppointmentId}
        onConsumeFocusConfirmAppointmentId={onConsumeFocusConfirmAppointmentId}
        onNewBooking={() => onNavigateSlot('agendar')}
      />
    );
  }

  // Tela Pendências da Cliente (sem informações financeiras)
  if (user && !staff && activeSlotId === 'pendencias') {
    return <ClientPendenciesPage onNavigateSlot={onNavigateSlot} />;
  }

  // Tela Histórico e Avaliações (Cliente)
  if (user && !staff && activeSlotId === 'historico') {
    return <ClientHistoryView onNewBooking={() => onNavigateSlot('agendar')} />;
  }

  // Tela Meus Pagamentos e Recibos (Cliente)
  if (user && !staff && activeSlotId === 'pagamentos') {
    return (
      <ClientMessagesReceiptsView
        clientId={user.id}
        clientName={user.fullName}
        initialFilter="receipts"
      />
    );
  }

  // Tela Mensagens (Chat direto com o Estúdio + Recibos e Agradecimentos)
  if (user && !staff && activeSlotId === 'mensagens') {
    return (
      <ClientMessagesCenter
        clientId={user.id}
        clientName={user.fullName}
        initialConversationId={focusConversationId}
      />
    );
  }

  // Tela Configurações: quando não autenticada
  if (!user) {
    return (
      <div className="flex h-full min-h-0 flex-1 flex-col items-center justify-center overflow-hidden px-6 text-center">
        <span className="flex h-12 w-12 items-center justify-center rounded-full border border-mq-gold/40 bg-mq-charcoal text-mq-gold">
          <User size={20} aria-hidden="true" />
        </span>
        <h1 className="mt-4 text-2xl font-semibold text-mq-white sm:text-3xl">
          Configurações
        </h1>
        <p className="mt-2 max-w-sm text-sm leading-relaxed text-mq-muted">
          Acesse sua conta para gerenciar seus dados cadastrais, alertas e reservas.
        </p>
        <div className="mt-6 flex flex-col items-center gap-3 sm:flex-row">
          <button
            type="button"
            onClick={() => onOpenAuth('login')}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-mq-gold px-6 text-sm font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 whitespace-nowrap shrink-0"
          >
            <LogIn size={16} aria-hidden="true" />
            <span>Entrar</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenAuth('signup')}
            className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-mq-gold/50 px-6 text-sm font-semibold text-mq-gold transition-colors duration-150 hover:bg-mq-gold/10 whitespace-nowrap shrink-0"
          >
            Criar conta
          </button>
        </div>
      </div>
    );
  }

    // Central de Configurações unificada (Admin vs Cliente)
    if (staff) {
      return (
        <AdminSettingsHub
          user={user}
          terms={terms}
          termsLoading={termsLoading}
          adminSessionToken={adminSessionToken}
          initialTab={pendingSettingsTab ?? 'conta'}
          initialArchiveCategory={pendingArchiveCategory}
          onConsumeInitialArchiveCategory={() => setPendingArchiveCategory(null)}
          focusArchiveId={focusArchiveId}
          onConsumeFocusArchiveId={onConsumeFocusArchiveId}
          autoOpenCopyrightSign={autoOpenCopyrightSign}
          onConsumeAutoOpenCopyrightSign={onConsumeAutoOpenCopyrightSign}
          onOpenTeam={
            canManageAdminTeam(user)
              ? () => onNavigateSlot('admin-equipe')
              : undefined
          }
          onSignOut={onSignOut}
        />
      );
    }

    return (
      <ClientSettingsHub
        user={user}
        terms={terms}
        termsLoading={termsLoading}
        initialTab="conta"
        focusArchiveId={focusArchiveId}
        onConsumeFocusArchiveId={onConsumeFocusArchiveId}
        onOpenReservations={() => onNavigateSlot('reservas')}
        onSignOut={onSignOut}
      />
    );
  };

  const showPersistentPendenciesBanner = Boolean(
    staff &&
      user &&
      (hasAdminPermission(user, 'pendencies') ||
        canViewCopyrightContract(user)) &&
      onOpenPendencies &&
      (openPendenciesCount > 0 ||
        (pendenciesSummary?.totalOpen ?? 0) > 0 ||
        (pendenciesSummary?.allPendencies.length ?? 0) > 0),
  );

  if (showPersistentPendenciesBanner && onOpenPendencies) {
    return (
      <div className="flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden">
        <AdminActivePendenciesBanner
          summary={pendenciesSummary}
          openPendenciesCount={openPendenciesCount}
          onResolveClick={onOpenPendencies}
        />
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <ModuleSuspense
            slotId={activeSlotId}
            activeNotificationId={activeNotificationId}
          >
            {renderSlotContent()}
          </ModuleSuspense>
        </div>
      </div>
    );
  }

  return (
    <ModuleSuspense
      slotId={activeSlotId}
      activeNotificationId={activeNotificationId}
    >
      {renderSlotContent()}
    </ModuleSuspense>
  );
}
