import { useState } from 'react';
import { CalendarClock, LogIn, Sparkles, User } from 'lucide-react';
import type { AuthenticatedUserSummary } from '../../layouts/MobileShell';
import type { AppNavId } from '../../types/layout';
import type {
  CatalogServiceItem,
  PendingBookingIntent,
} from '../../utils/catalog';
import { isStaffRole } from '../../utils/scheduling';
import { AccountProfileView } from '../account/AccountProfileView';
import { AdminAppointmentsManager } from '../admin/AdminAppointmentsManager';
import { AdminCashFlowView } from '../admin/AdminCashFlowView';
import { AdminCrmView } from '../admin/AdminCrmView';
import { AdminDashboardView } from '../admin/AdminDashboardView';
import { AdminInvitesManager } from '../admin/AdminInvitesManager';
import { AdminScheduleSettingsManager } from '../admin/AdminScheduleSettingsManager';
import { AdminServicesManager } from '../admin/AdminServicesManager';
import type { ActiveTermsVersion } from '../auth/TermsModal';
import { BrandLogo } from '../brand/BrandLogo';
import { PublicServicesShowcase } from '../catalog/PublicServicesShowcase';
import { ClientAppointmentsView } from '../client/ClientAppointmentsView';
import { ClientBookingView } from '../client/ClientBookingView';
import { ClientDashboardView } from '../client/ClientDashboardView';
import { PwaInstallBar } from '../pwa/PwaInstallBar';

interface CleanModuleCanvasProps {
  readonly activeSlotId: AppNavId;
  readonly user: AuthenticatedUserSummary | null;
  readonly adminSessionToken?: string | null;
  readonly terms: ActiveTermsVersion;
  readonly termsLoading: boolean;
  readonly selectedBookingIntent: PendingBookingIntent | null;
  readonly onBookService: (service: CatalogServiceItem) => void;
  readonly onNavigateSlot: (slotId: AppNavId) => void;
  readonly onClearBookingIntent: () => void;
  readonly onOpenAuth: (initialTab?: 'login' | 'signup') => void;
  readonly onSignOut: () => void;
}

export function CleanModuleCanvas({
  activeSlotId,
  user,
  adminSessionToken = null,
  terms,
  termsLoading,
  selectedBookingIntent,
  onBookService,
  onNavigateSlot,
  onClearBookingIntent,
  onOpenAuth,
  onSignOut,
}: CleanModuleCanvasProps) {
  const [appointmentsRefreshKey, setAppointmentsRefreshKey] = useState(0);
  const staff = user ? isStaffRole(user.role) : false;

  // Módulos Administrativos (acessíveis apenas para role owner | admin)
  if (staff && user) {
    if (activeSlotId === 'admin-dashboard') {
      return (
        <AdminDashboardView
          sessionToken={adminSessionToken}
          onNavigateSlot={onNavigateSlot}
        />
      );
    }

    if (activeSlotId === 'admin-agenda') {
      return <AdminAppointmentsManager sessionToken={adminSessionToken} />;
    }

    if (activeSlotId === 'admin-crm') {
      return <AdminCrmView sessionToken={adminSessionToken} />;
    }

    if (activeSlotId === 'admin-caixa') {
      return <AdminCashFlowView sessionToken={adminSessionToken} />;
    }

    if (activeSlotId === 'admin-servicos') {
      return <AdminServicesManager sessionToken={adminSessionToken} />;
    }

    if (activeSlotId === 'admin-horarios') {
      return (
        <AdminScheduleSettingsManager sessionToken={adminSessionToken} />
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
          }}
          sessionToken={adminSessionToken}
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
          onNavigateSlot={onNavigateSlot}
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
                Bem-vinda,{' '}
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
        onNewBooking={() => onNavigateSlot('agendar')}
      />
    );
  }

  // Tela Conta: quando não autenticada
  if (!user) {
    return (
      <div className="flex h-full min-h-0 flex-1 flex-col items-center justify-center overflow-hidden px-6 text-center">
        <span className="flex h-12 w-12 items-center justify-center rounded-full border border-mq-gold/40 bg-mq-charcoal text-mq-gold">
          <User size={20} aria-hidden="true" />
        </span>
        <h1 className="mt-4 text-2xl font-semibold text-mq-white sm:text-3xl">
          Conta
        </h1>
        <p className="mt-2 max-w-sm text-sm leading-relaxed text-mq-muted">
          Acesse sua conta para consultar seus dados cadastrais e reservas.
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

  // Tela Conta (Identifica Cliente vs Administradora/Proprietária)
  return (
    <AccountProfileView
      user={user}
      terms={terms}
      termsLoading={termsLoading}
      adminSessionToken={adminSessionToken}
      onSignOut={onSignOut}
      onOpenReservations={
        !staff ? () => onNavigateSlot('reservas') : undefined
      }
      onOpenTeamInvites={
        user.role === 'owner'
          ? () => onNavigateSlot('admin-equipe')
          : undefined
      }
    />
  );
}
