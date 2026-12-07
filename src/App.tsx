import { Suspense, lazy, useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { LogIn } from 'lucide-react';
import type { AdminPortalSubroute } from './components/admin/AdminPortalApp';
import { AuthClientView } from './components/auth/AuthClientView';
import {
  FALLBACK_LGPD_TERMS,
  type ActiveTermsVersion,
} from './components/auth/TermsModal';
import { BrandLogo } from './components/brand/BrandLogo';
import { PublicServicesShowcase } from './components/catalog/PublicServicesShowcase';
import { CleanModuleCanvas } from './components/workspace/CleanModuleCanvas';
import { useBreakpoint } from './hooks/useBreakpoint';
import { DesktopShell } from './layouts/DesktopShell';
import {
  MobileShell,
  type AuthenticatedClientSummary,
} from './layouts/MobileShell';
import { supabase } from './lib/supabase';
import { DEFAULT_SLOT_ID, NAV_SLOTS, resolveSlotByHash } from './routes/slots';
import type { AppNavId } from './types/layout';
import {
  buildBookingIntentFromService,
  loadBookingIntentFromSession,
  saveBookingIntentToSession,
  type CatalogServiceItem,
  type PendingBookingIntent,
} from './utils/catalog';

const AdminPortalApp = lazy(() =>
  import('./components/admin/AdminPortalApp').then((mod) => ({
    default: mod.AdminPortalApp,
  })),
);

interface PortalCheckResponse {
  isAdminPortal?: boolean;
  subroute?: AdminPortalSubroute | null;
}

function isNonRootPathname(): boolean {
  if (typeof window === 'undefined') return false;
  const pathname = window.location.pathname.replace(/\/+$/, '') || '/';
  return pathname !== '/' && pathname !== '/index.html';
}

function resolveInitialGuestAuthView(): 'login' | 'signup' | null {
  if (typeof window === 'undefined') return null;
  const hash = window.location.hash.trim().toLowerCase();
  if (hash === '#entrar' || hash === '#login') return 'login';
  if (hash === '#cadastro' || hash === '#criar-conta') return 'signup';
  return null;
}

export default function App() {
  const viewport = useBreakpoint();

  // Verifica no servidor se o pathname atual corresponde à rota administrativa oculta
  const [portalStatus, setPortalStatus] = useState<
    | { readonly state: 'checking' }
    | { readonly state: 'public' }
    | { readonly state: 'admin'; readonly subroute: AdminPortalSubroute }
  >(() => (isNonRootPathname() ? { state: 'checking' } : { state: 'public' }));

  const [activeSlotId, setActiveSlotId] = useState<AppNavId>(() => {
    if (typeof window === 'undefined') {
      return DEFAULT_SLOT_ID;
    }
    return resolveSlotByHash(window.location.hash);
  });

  // Vitrine Pública abre instantaneamente sem exigir login; Entrar/Agendar conduz ao AuthClientView
  const [guestAuthView, setGuestAuthView] = useState<'login' | 'signup' | null>(
    () => resolveInitialGuestAuthView(),
  );

  // Intenção de agendamento preservada ao direcionar usuária deslogada para autenticação
  const [pendingBookingIntent, setPendingBookingIntent] =
    useState<PendingBookingIntent | null>(() => loadBookingIntentFromSession());

  // Sessão da cliente autenticada e versão vigente dos Termos LGPD
  const [authLoading, setAuthLoading] = useState<boolean>(() =>
    Boolean(supabase),
  );
  const [userSummary, setUserSummary] =
    useState<AuthenticatedClientSummary | null>(null);
  const [terms, setTerms] = useState<ActiveTermsVersion>(FALLBACK_LGPD_TERMS);
  const [termsLoading, setTermsLoading] = useState<boolean>(false);

  useEffect(() => {
    if (!isNonRootPathname()) {
      setPortalStatus({ state: 'public' });
      return;
    }

    let active = true;
    const checkPortalRoute = async () => {
      try {
        const pathname = window.location.pathname;
        const response = await fetch(
          `/api/admin/portal-check?path=${encodeURIComponent(pathname)}`,
          {
            method: 'GET',
            headers: { Accept: 'application/json' },
          },
        );
        if (!active) return;

        if (response.ok) {
          const data = (await response.json()) as PortalCheckResponse;
          if (data.isAdminPortal && data.subroute) {
            setPortalStatus({ state: 'admin', subroute: data.subroute });
            return;
          }
        }
        setPortalStatus({ state: 'public' });
      } catch {
        if (active) {
          setPortalStatus({ state: 'public' });
        }
      }
    };

    void checkPortalRoute();
    return () => {
      active = false;
    };
  }, []);

  // Carrega versão vigente dos Termos LGPD quando Supabase estiver ativo
  useEffect(() => {
    const client = supabase;
    if (!client || portalStatus.state !== 'public') return;
    let active = true;

    const loadCurrentTerms = async () => {
      setTermsLoading(true);
      try {
        const { data, error } = await client
          .from('terms_versions')
          .select('id, version, content, published_at')
          .eq('is_current', true)
          .order('published_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (active && !error && data) {
          setTerms({
            id: data.id,
            version: data.version,
            content: data.content,
            publishedAt: data.published_at,
          });
        }
      } finally {
        if (active) {
          setTermsLoading(false);
        }
      }
    };

    void loadCurrentTerms();
    return () => {
      active = false;
    };
  }, [portalStatus.state]);

  // Sincroniza sessão ativa do Supabase Auth e restaura intenção de agendamento ao autenticar
  useEffect(() => {
    const client = supabase;
    if (!client) {
      setAuthLoading(false);
      return;
    }
    if (portalStatus.state !== 'public') return;
    let active = true;

    const hydrateProfile = async (currentSession: Session | null) => {
      if (!active) return;
      if (!currentSession?.user) {
        setUserSummary(null);
        setAuthLoading(false);
        return;
      }

      const meta = currentSession.user.user_metadata ?? {};
      const fallback: AuthenticatedClientSummary = {
        fullName:
          typeof meta.full_name === 'string' && meta.full_name.trim()
            ? meta.full_name
            : 'Cliente',
        email: currentSession.user.email ?? '',
        cpf: typeof meta.cpf === 'string' ? meta.cpf : '',
        phone: typeof meta.phone === 'string' ? meta.phone : '',
      };

      const { data: profile } = await client
        .from('profiles')
        .select('full_name, email, cpf, phone')
        .eq('id', currentSession.user.id)
        .maybeSingle();

      if (!active) return;
      if (profile) {
        setUserSummary({
          fullName: profile.full_name,
          email: profile.email,
          cpf: profile.cpf,
          phone: profile.phone,
        });
      } else {
        setUserSummary(fallback);
      }

      setGuestAuthView(null);
      if (loadBookingIntentFromSession()) {
        setActiveSlotId('agendar');
      }
      setAuthLoading(false);
    };

    void client.auth
      .getSession()
      .then(({ data }) => {
        void hydrateProfile(data.session);
      })
      .catch(() => {
        if (active) {
          setUserSummary(null);
          setAuthLoading(false);
        }
      });

    const { data: subscription } = client.auth.onAuthStateChange(
      (_event, nextSession) => {
        void hydrateProfile(nextSession);
      },
    );

    return () => {
      active = false;
      subscription.subscription.unsubscribe();
    };
  }, [portalStatus.state]);

  useEffect(() => {
    const handleHashChange = () => {
      const authHash = resolveInitialGuestAuthView();
      if (authHash) {
        setGuestAuthView(authHash);
        return;
      }
      setGuestAuthView(null);
      setActiveSlotId(resolveSlotByHash(window.location.hash));
    };

    window.addEventListener('hashchange', handleHashChange);
    return () => {
      window.removeEventListener('hashchange', handleHashChange);
    };
  }, []);

  if (portalStatus.state === 'checking') {
    return <div className="h-dvh w-full overflow-hidden bg-mq-black" />;
  }

  if (portalStatus.state === 'admin') {
    return (
      <Suspense
        fallback={
          <div className="h-dvh w-full overflow-hidden bg-mq-black" />
        }
      >
        <AdminPortalApp initialSubroute={portalStatus.subroute} />
      </Suspense>
    );
  }

  if (authLoading) {
    return <div className="h-dvh w-full overflow-hidden bg-mq-black" />;
  }

  const handleSelectSlot = (slotId: AppNavId) => {
    setActiveSlotId(slotId);
    const targetSlot = NAV_SLOTS.find((slot) => slot.id === slotId);
    if (targetSlot && typeof window !== 'undefined') {
      window.history.replaceState(null, '', targetSlot.path);
    }
  };

  const handleOpenAuth = (tab: 'login' | 'signup' = 'login') => {
    setGuestAuthView(tab);
    if (typeof window !== 'undefined') {
      window.history.replaceState(
        null,
        '',
        tab === 'signup' ? '#cadastro' : '#entrar',
      );
    }
  };

  const handleBackToShowcase = () => {
    setGuestAuthView(null);
    if (typeof window !== 'undefined') {
      window.history.replaceState(null, '', '/');
    }
  };

  const handleBookService = (service: CatalogServiceItem) => {
    const intent = buildBookingIntentFromService(service);
    setPendingBookingIntent(intent);
    saveBookingIntentToSession(intent);

    if (!userSummary) {
      // Usuária deslogada é conduzida suavemente ao login preservando a intenção do serviço
      handleOpenAuth('login');
      return;
    }

    handleSelectSlot('agendar');
  };

  const handleClearBookingIntent = () => {
    setPendingBookingIntent(null);
    saveBookingIntentToSession(null);
  };

  const handleSignOut = () => {
    const client = supabase;
    if (client) {
      void client.auth.signOut();
    }
    setUserSummary(null);
    setGuestAuthView(null);
    setActiveSlotId(DEFAULT_SLOT_ID);
    if (typeof window !== 'undefined') {
      window.history.replaceState(null, '', '/');
    }
  };

  // MODO CONVIDADO (DESLOGADO)
  if (!userSummary) {
    if (guestAuthView) {
      return (
        <AuthClientView
          initialMode={guestAuthView}
          isMobile={viewport.deviceMode === 'mobile'}
          terms={terms}
          termsLoading={termsLoading}
          pendingBooking={pendingBookingIntent}
          backLabel="Voltar à vitrine"
          onBack={handleBackToShowcase}
          onAuthenticated={() => {
            setGuestAuthView(null);
            handleSelectSlot(pendingBookingIntent ? 'agendar' : 'servicos');
          }}
        />
      );
    }

    // Vitrine Pública de Serviços (100dvh, sem menus do sistema logado, acesso imediato)
    return (
      <div
        data-testid="guest-vitrine-shell"
        className="flex h-dvh w-full flex-col overflow-hidden bg-mq-black text-mq-white"
      >
        <header className="flex h-[56px] shrink-0 items-center justify-between gap-4 border-b border-mq-border bg-mq-charcoal px-4 lg:h-[60px] lg:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <BrandLogo size="sm" />
            <span className="truncate font-display text-lg font-semibold tracking-wide text-mq-white">
              Mariane Quintiliano
            </span>
          </div>

          <button
            type="button"
            onClick={() => handleOpenAuth('login')}
            className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg border border-mq-gold/65 bg-mq-black px-4 text-xs font-semibold text-mq-gold transition-colors duration-150 hover:bg-mq-gold hover:text-mq-black whitespace-nowrap shrink-0"
          >
            <LogIn size={15} aria-hidden="true" />
            <span>Entrar</span>
          </button>
        </header>

        <main className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <PublicServicesShowcase onBookService={handleBookService} />
        </main>
      </div>
    );
  }

  // MODO CLIENTE AUTENTICADA (Shell completo Mobile/Desktop em 100dvh)
  const workspace = (
    <CleanModuleCanvas
      activeSlotId={activeSlotId}
      user={userSummary}
      terms={terms}
      termsLoading={termsLoading}
      selectedBookingIntent={pendingBookingIntent}
      onBookService={handleBookService}
      onNavigateSlot={handleSelectSlot}
      onClearBookingIntent={handleClearBookingIntent}
      onOpenAuth={handleOpenAuth}
      onSignOut={handleSignOut}
    />
  );

  if (viewport.deviceMode === 'mobile') {
    return (
      <MobileShell
        slots={NAV_SLOTS}
        activeSlotId={activeSlotId}
        onSelectSlot={handleSelectSlot}
        onOpenAuth={handleOpenAuth}
        onSignOut={handleSignOut}
        user={userSummary}
      >
        {workspace}
      </MobileShell>
    );
  }

  return (
    <DesktopShell
      slots={NAV_SLOTS}
      activeSlotId={activeSlotId}
      onSelectSlot={handleSelectSlot}
      onOpenAuth={handleOpenAuth}
      onSignOut={handleSignOut}
      user={userSummary}
    >
      {workspace}
    </DesktopShell>
  );
}
