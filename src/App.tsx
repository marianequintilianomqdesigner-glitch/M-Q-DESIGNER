import { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import type { AdminPortalSubroute } from './components/admin/AdminPortalApp';
import { AuthClientView } from './components/auth/AuthClientView';
import { FoundationWorkspace } from './components/workspace/FoundationWorkspace';
import { useBreakpoint } from './hooks/useBreakpoint';
import { useOnlineStatus } from './hooks/useOnlineStatus';
import { DesktopShell, type HealthSummary } from './layouts/DesktopShell';
import { MobileShell } from './layouts/MobileShell';
import { DEFAULT_SLOT_ID, NAV_SLOTS, resolveSlotByHash } from './routes/slots';
import type { AppNavId } from './types/layout';

const AdminPortalApp = lazy(() =>
  import('./components/admin/AdminPortalApp').then((mod) => ({
    default: mod.AdminPortalApp,
  })),
);

interface HealthApiResponse {
  status?: 'ok' | 'degraded';
  timestamp?: string;
  checks?: {
    api?: string;
    database?: string;
    smtp?: string;
  };
}

interface PortalCheckResponse {
  isAdminPortal?: boolean;
  subroute?: AdminPortalSubroute | null;
}

const STATUS_LABELS: Record<string, string> = {
  operational: 'Operacional',
  connected: 'Conectado',
  configured: 'Configurado',
  not_configured: 'Aguardando variáveis (.env)',
  unreachable: 'Indisponível',
};

function formatCheckLabel(raw: string | undefined): string {
  if (!raw) {
    return 'Indisponível';
  }
  return STATUS_LABELS[raw] ?? raw;
}

function isNonRootPathname(): boolean {
  if (typeof window === 'undefined') return false;
  const pathname = window.location.pathname.replace(/\/+$/, '') || '/';
  return pathname !== '/' && pathname !== '/index.html';
}

export default function App() {
  const viewport = useBreakpoint();
  const isOnline = useOnlineStatus();

  // Verifica no servidor se o pathname atual corresponde à rota administrativa oculta
  const [portalStatus, setPortalStatus] = useState<
    | { readonly state: 'checking' }
    | { readonly state: 'public' }
    | { readonly state: 'admin'; readonly subroute: AdminPortalSubroute }
  >(() => (isNonRootPathname() ? { state: 'checking' } : { state: 'public' }));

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

  const [activeSlotId, setActiveSlotId] = useState<AppNavId>(() => {
    if (typeof window === 'undefined') {
      return DEFAULT_SLOT_ID;
    }
    return resolveSlotByHash(window.location.hash);
  });

  const [health, setHealth] = useState<HealthSummary>({
    status: 'idle',
    api: 'Pendente',
    database: 'Pendente',
    smtp: 'Pendente',
    checkedAt: null,
  });

  const checkHealth = useCallback(async () => {
    setHealth((prev) => ({ ...prev, status: 'loading' }));

    try {
      const response = await fetch('/api/health', {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const data = (await response.json()) as HealthApiResponse;
      const checkedTime = new Date(
        data.timestamp ?? Date.now(),
      ).toLocaleTimeString('pt-BR', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });

      setHealth({
        status: data.status === 'degraded' ? 'degraded' : 'ok',
        api: formatCheckLabel(data.checks?.api),
        database: formatCheckLabel(data.checks?.database),
        smtp: formatCheckLabel(data.checks?.smtp),
        checkedAt: checkedTime,
      });
    } catch {
      setHealth({
        status: 'error',
        api: 'Sem resposta',
        database: 'Indisponível',
        smtp: 'Indisponível',
        checkedAt: new Date().toLocaleTimeString('pt-BR', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }),
      });
    }
  }, []);

  useEffect(() => {
    if (portalStatus.state === 'public') {
      void checkHealth();
    }
  }, [checkHealth, portalStatus.state]);

  useEffect(() => {
    const handleHashChange = () => {
      setActiveSlotId(resolveSlotByHash(window.location.hash));
    };

    window.addEventListener('hashchange', handleHashChange);
    return () => {
      window.removeEventListener('hashchange', handleHashChange);
    };
  }, []);

  if (portalStatus.state === 'checking') {
    return <div className="h-[100dvh] w-full overflow-hidden bg-mq-black" />;
  }

  if (portalStatus.state === 'admin') {
    return (
      <Suspense
        fallback={
          <div className="h-[100dvh] w-full overflow-hidden bg-mq-black" />
        }
      >
        <AdminPortalApp initialSubroute={portalStatus.subroute} />
      </Suspense>
    );
  }

  const handleSelectSlot = (slotId: AppNavId) => {
    setActiveSlotId(slotId);
    const targetSlot = NAV_SLOTS.find((slot) => slot.id === slotId);
    if (targetSlot && typeof window !== 'undefined') {
      window.history.replaceState(null, '', targetSlot.path);
    }
  };

  const activeSlot =
    NAV_SLOTS.find((slot) => slot.id === activeSlotId) ?? NAV_SLOTS[0];

  const workspace =
    activeSlot.id === 'perfil' ? (
      <AuthClientView />
    ) : (
      <FoundationWorkspace
        activeSlot={activeSlot}
        viewport={viewport}
        health={health}
        onCheckHealth={() => {
          void checkHealth();
        }}
        onSelectSlot={handleSelectSlot}
      />
    );

  if (viewport.deviceMode === 'mobile') {
    return (
      <MobileShell
        slots={NAV_SLOTS}
        activeSlotId={activeSlotId}
        onSelectSlot={handleSelectSlot}
        isOnline={isOnline}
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
      isOnline={isOnline}
      health={health}
      onCheckHealth={() => {
        void checkHealth();
      }}
    >
      {workspace}
    </DesktopShell>
  );
}
