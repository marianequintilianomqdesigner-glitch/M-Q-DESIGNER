import { Suspense, lazy, useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import type { AdminPortalSubroute } from './components/admin/AdminPortalApp';
import { AuthClientView } from './components/auth/AuthClientView';
import {
  FALLBACK_LGPD_TERMS,
  type ActiveTermsVersion,
} from './components/auth/TermsModal';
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

function resolveInitialAuthTab(): 'login' | 'signup' {
  if (typeof window === 'undefined') return 'login';
  const hash = window.location.hash.trim().toLowerCase();
  if (hash === '#cadastro' || hash === '#criar-conta') return 'signup';
  return 'login';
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

  // Aba inicial da tela de acesso quando a cliente ainda não está autenticada
  const [initialAuthTab, setInitialAuthTab] = useState<'login' | 'signup'>(() =>
    resolveInitialAuthTab(),
  );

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

  // Sincroniza sessão ativa do Supabase Auth para liberar o sistema apenas após login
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
      const hash = window.location.hash.trim().toLowerCase();
      if (hash === '#cadastro' || hash === '#criar-conta') {
        setInitialAuthTab('signup');
        return;
      }
      if (hash === '#entrar' || hash === '#login') {
        setInitialAuthTab('login');
        return;
      }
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
    setInitialAuthTab(tab);
    setUserSummary(null);
    if (typeof window !== 'undefined') {
      window.history.replaceState(
        null,
        '',
        tab === 'signup' ? '#cadastro' : '#entrar',
      );
    }
  };

  const handleSignOut = () => {
    const client = supabase;
    if (client) {
      void client.auth.signOut();
    }
    setUserSummary(null);
    setInitialAuthTab('login');
    setActiveSlotId(DEFAULT_SLOT_ID);
    if (typeof window !== 'undefined') {
      window.history.replaceState(null, '', '/');
    }
  };

  // Sem sessão ativa: exibe exclusivamente a tela de Login / Criar conta (sem menus ou ícones do sistema)
  if (!userSummary) {
    return (
      <AuthClientView
        initialMode={initialAuthTab}
        isMobile={viewport.deviceMode === 'mobile'}
        terms={terms}
        termsLoading={termsLoading}
        onAuthenticated={() => {
          handleSelectSlot('inicio');
        }}
      />
    );
  }

  const workspace = (
    <CleanModuleCanvas
      activeSlotId={activeSlotId}
      user={userSummary}
      terms={terms}
      termsLoading={termsLoading}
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
