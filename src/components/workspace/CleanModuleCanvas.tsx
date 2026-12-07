import { useState } from 'react';
import {
  Calendar,
  Clock,
  LogIn,
  LogOut,
  ShieldCheck,
  Sparkles,
  User,
} from 'lucide-react';
import type { AuthenticatedClientSummary } from '../../layouts/MobileShell';
import type { AppNavId } from '../../types/layout';
import {
  formatDuration,
  formatPriceBRL,
  PERIOD_LABELS,
  type CatalogServiceItem,
  type PendingBookingIntent,
} from '../../utils/catalog';
import { maskCpfDisplay, maskPhoneDisplay } from '../../utils/validators';
import {
  FALLBACK_LGPD_TERMS,
  TermsModal,
  type ActiveTermsVersion,
} from '../auth/TermsModal';
import { BrandLogo } from '../brand/BrandLogo';
import { PublicServicesShowcase } from '../catalog/PublicServicesShowcase';

interface CleanModuleCanvasProps {
  readonly activeSlotId: AppNavId;
  readonly user: AuthenticatedClientSummary | null;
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
  terms,
  termsLoading,
  selectedBookingIntent,
  onBookService,
  onNavigateSlot,
  onClearBookingIntent,
  onOpenAuth,
  onSignOut,
}: CleanModuleCanvasProps) {
  const [termsModalOpen, setTermsModalOpen] = useState(false);

  // Tela Início: limpa, elegante, sem dados de sistema ou fictícios e sem rolagem
  if (activeSlotId === 'inicio') {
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
                onClick={() => onNavigateSlot('servicos')}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-mq-gold px-7 text-sm font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 whitespace-nowrap"
              >
                <Sparkles size={16} aria-hidden="true" />
                <span>Explorar serviços</span>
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
      </div>
    );
  }

  // Tela Serviços: Vitrine completa em 100dvh com filtro por categorias e carrossel
  if (activeSlotId === 'servicos') {
    return <PublicServicesShowcase onBookService={onBookService} />;
  }

  // Tela Agendar: exibe serviço preservado da vitrine ou convida a selecionar um serviço
  if (activeSlotId === 'agendar') {
    if (selectedBookingIntent) {
      return (
        <div className="flex h-full min-h-0 flex-1 flex-col items-center justify-center overflow-hidden px-4 py-4 sm:px-6">
          <div
            data-testid="selected-service-booking-card"
            className="w-full max-w-lg overflow-hidden rounded-xl border border-mq-gold/50 bg-mq-charcoal shadow-2xl"
          >
            <div className="flex items-center justify-between gap-3 border-b border-mq-border bg-mq-black px-5 py-4">
              <div className="min-w-0">
                <p className="text-xs font-medium text-mq-gold">
                  Serviço selecionado · {selectedBookingIntent.categoryName}
                </p>
                <h1 className="mt-0.5 truncate font-display text-2xl font-semibold text-mq-white">
                  {selectedBookingIntent.serviceName}
                </h1>
              </div>
              <span className="shrink-0 font-mono text-lg font-semibold text-mq-gold tabular-nums">
                {formatPriceBRL(selectedBookingIntent.price)}
              </span>
            </div>

            <div className="space-y-4 px-5 py-5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-mq-muted">
                <span className="inline-flex items-center gap-1.5 font-mono text-mq-white tabular-nums">
                  <Clock size={14} className="text-mq-gold" aria-hidden="true" />
                  Duração média:{' '}
                  {formatDuration(selectedBookingIntent.durationMinutes)}
                </span>
                <span>
                  Turnos:{' '}
                  {selectedBookingIntent.allowedPeriods
                    .map((period) => PERIOD_LABELS[period])
                    .join(' · ')}
                </span>
              </div>

              <p className="text-sm leading-relaxed text-mq-muted">
                Sua escolha foi preservada com sucesso. Na próxima etapa você
                poderá escolher data e horário livre para concluir a reserva.
              </p>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    onClearBookingIntent();
                    onNavigateSlot('servicos');
                  }}
                  className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-mq-border bg-mq-black px-4 text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold/60 hover:text-mq-gold whitespace-nowrap"
                >
                  Trocar serviço
                </button>
              </div>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div className="flex h-full min-h-0 flex-1 flex-col items-center justify-center overflow-hidden px-6 text-center">
        <span className="flex h-12 w-12 items-center justify-center rounded-full border border-mq-gold/40 bg-mq-charcoal text-mq-gold">
          <Calendar size={20} aria-hidden="true" />
        </span>
        <h1 className="mt-4 text-2xl font-semibold text-mq-white sm:text-3xl">
          Agendar
        </h1>
        <p className="mt-2 max-w-sm text-sm leading-relaxed text-mq-muted">
          Selecione um serviço na vitrine para iniciar seu agendamento.
        </p>
        <button
          type="button"
          onClick={() => onNavigateSlot('servicos')}
          className="mt-6 inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-mq-gold px-6 text-sm font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 whitespace-nowrap"
        >
          <Sparkles size={16} aria-hidden="true" />
          <span>Ver serviços</span>
        </button>
      </div>
    );
  }

  // Tela Perfil: quando não autenticada, convida com leveza para a tela dedicada de Login/Cadastro
  if (!user) {
    return (
      <div className="flex h-full min-h-0 flex-1 flex-col items-center justify-center overflow-hidden px-6 text-center">
        <span className="flex h-12 w-12 items-center justify-center rounded-full border border-mq-gold/40 bg-mq-charcoal text-mq-gold">
          <User size={20} aria-hidden="true" />
        </span>
        <h1 className="mt-4 text-2xl font-semibold text-mq-white sm:text-3xl">
          Perfil
        </h1>
        <p className="mt-2 max-w-sm text-sm leading-relaxed text-mq-muted">
          Acesse sua conta para consultar seus dados cadastrais e preferências.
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

  // Tela Perfil (Cliente Autenticada): limpa, compacta, sem rolagem
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col items-center justify-center overflow-hidden px-4 py-4 sm:px-6">
      <div className="w-full max-w-xl rounded-xl border border-mq-border bg-mq-charcoal p-5 sm:p-6">
        <div className="flex items-center justify-between gap-3 border-b border-mq-border pb-4">
          <div className="min-w-0">
            <p className="text-xs font-medium text-mq-gold">Minha Conta</p>
            <h1 className="mt-0.5 truncate text-2xl font-semibold text-mq-white">
              {user.fullName}
            </h1>
          </div>

          <button
            type="button"
            onClick={onSignOut}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-mq-border bg-mq-black px-4 text-xs font-semibold text-mq-white transition-colors duration-150 hover:border-mq-gold/60 hover:text-mq-gold whitespace-nowrap shrink-0"
          >
            <LogOut size={15} aria-hidden="true" />
            <span>Sair</span>
          </button>
        </div>

        <dl className="mt-4 divide-y divide-mq-border text-sm">
          <div className="flex items-center justify-between gap-4 py-3">
            <dt className="text-mq-muted">E-mail</dt>
            <dd className="truncate font-mono text-xs text-mq-white">
              {user.email}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-4 py-3">
            <dt className="text-mq-muted">CPF</dt>
            <dd className="font-mono text-xs text-mq-gold tabular-nums">
              {user.cpf ? maskCpfDisplay(user.cpf) : 'Cadastrado'}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-4 py-3">
            <dt className="text-mq-muted">Telefone</dt>
            <dd className="font-mono text-xs text-mq-white tabular-nums">
              {user.phone ? maskPhoneDisplay(user.phone) : 'Cadastrado'}
            </dd>
          </div>
        </dl>

        <div className="mt-5 flex justify-end">
          <button
            type="button"
            onClick={() => setTermsModalOpen(true)}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-mq-gold/50 px-4 text-xs font-semibold text-mq-gold transition-colors duration-150 hover:bg-mq-gold/10 whitespace-nowrap"
          >
            <ShieldCheck size={15} aria-hidden="true" />
            <span>Termos de Privacidade (LGPD)</span>
          </button>
        </div>
      </div>

      <TermsModal
        isOpen={termsModalOpen}
        terms={terms ?? FALLBACK_LGPD_TERMS}
        loading={termsLoading}
        onClose={() => setTermsModalOpen(false)}
        onAccept={() => setTermsModalOpen(false)}
      />
    </div>
  );
}
