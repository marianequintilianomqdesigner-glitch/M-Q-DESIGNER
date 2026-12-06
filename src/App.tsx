import { useCallback, useEffect, useState } from 'react';
import { FoundationWorkspace } from './components/workspace/FoundationWorkspace';
import { useBreakpoint } from './hooks/useBreakpoint';
import { useOnlineStatus } from './hooks/useOnlineStatus';
import { DesktopShell, type HealthSummary } from './layouts/DesktopShell';
import { MobileShell } from './layouts/MobileShell';
import { DEFAULT_SLOT_ID, NAV_SLOTS, resolveSlotByHash } from './routes/slots';
import type { AppNavId } from './types/layout';

interface HealthApiResponse {
  status?: 'ok' | 'degraded';
  timestamp?: string;
  checks?: {
    api?: string;
    database?: string;
    smtp?: string;
  };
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

export default function App() {
  const viewport = useBreakpoint();
  const isOnline = useOnlineStatus();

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
      const checkedTime = new Date(data.timestamp ?? Date.now()).toLocaleTimeString(
        'pt-BR',
        { hour: '2-digit', minute: '2-digit', second: '2-digit' },
      );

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
    void checkHealth();
  }, [checkHealth]);

  useEffect(() => {
    const handleHashChange = () => {
      setActiveSlotId(resolveSlotByHash(window.location.hash));
    };

    window.addEventListener('hashchange', handleHashChange);
    return () => {
      window.removeEventListener('hashchange', handleHashChange);
    };
  }, []);

  const handleSelectSlot = (slotId: AppNavId) => {
    setActiveSlotId(slotId);
    const targetSlot = NAV_SLOTS.find((slot) => slot.id === slotId);
    if (targetSlot && typeof window !== 'undefined') {
      window.history.replaceState(null, '', targetSlot.path);
    }
  };

  const activeSlot =
    NAV_SLOTS.find((slot) => slot.id === activeSlotId) ?? NAV_SLOTS[0];

  const workspace = (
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
