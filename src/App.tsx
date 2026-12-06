import { useEffect, useState } from 'react';
import { FigmaTokensPanel } from './components/structure/FigmaTokensPanel';
import { StructureOverview } from './components/structure/StructureOverview';
import { SupabaseLayerPanel } from './components/structure/SupabaseLayerPanel';
import { appEnv } from './config/env';
import { useBreakpoint } from './hooks/useBreakpoint';
import { ResponsiveShell } from './layouts/ResponsiveShell';
import {
  DEFAULT_SLOT_ID,
  STRUCTURE_SLOTS,
  resolveSlotByHash,
} from './routes/slots';
import type { StructureSlotId } from './types/layout';

export default function App() {
  const viewport = useBreakpoint();
  const [activeSlotId, setActiveSlotId] = useState<StructureSlotId>(() => {
    if (typeof window === 'undefined') {
      return DEFAULT_SLOT_ID;
    }
    return resolveSlotByHash(window.location.hash);
  });

  useEffect(() => {
    const handleHashChange = () => {
      setActiveSlotId(resolveSlotByHash(window.location.hash));
    };

    window.addEventListener('hashchange', handleHashChange);
    return () => {
      window.removeEventListener('hashchange', handleHashChange);
    };
  }, []);

  const handleSelectSlot = (slotId: StructureSlotId) => {
    setActiveSlotId(slotId);
    const targetSlot = STRUCTURE_SLOTS.find((slot) => slot.id === slotId);
    if (targetSlot && typeof window !== 'undefined') {
      window.history.replaceState(null, '', targetSlot.path);
    }
  };

  return (
    <ResponsiveShell
      appName={appEnv.appName}
      slots={STRUCTURE_SLOTS}
      activeSlotId={activeSlotId}
      onSelectSlot={handleSelectSlot}
      viewport={viewport}
    >
      {activeSlotId === 'canvas' && <StructureOverview viewport={viewport} />}
      {activeSlotId === 'tokens' && <FigmaTokensPanel />}
      {activeSlotId === 'supabase' && <SupabaseLayerPanel />}
    </ResponsiveShell>
  );
}
