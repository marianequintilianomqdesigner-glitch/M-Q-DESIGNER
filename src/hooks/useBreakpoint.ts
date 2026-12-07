import { useEffect, useState } from 'react';
import type { ViewportMetrics } from '../types/layout';
import { getViewportMetrics } from '../utils/responsive';

function readWindowWidth(): number {
  if (typeof window === 'undefined') {
    return 1440;
  }
  const width = window.innerWidth || document.documentElement?.clientWidth || 1440;
  return width > 0 ? width : 1440;
}

/**
 * Hook responsivo reativo para alternar comportamentos entre Mobile, Tablet e Desktop.
 */
export function useBreakpoint(): ViewportMetrics {
  const [metrics, setMetrics] = useState<ViewportMetrics>(() =>
    getViewportMetrics(readWindowWidth()),
  );

  useEffect(() => {
    const handleResize = () => {
      const next = getViewportMetrics(readWindowWidth());
      setMetrics((prev) =>
        prev.width === next.width && prev.breakpoint === next.breakpoint
          ? prev
          : next,
      );
    };

    handleResize();
    window.addEventListener('resize', handleResize, { passive: true });
    window.addEventListener('orientationchange', handleResize, { passive: true });
    return () => {
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('orientationchange', handleResize);
    };
  }, []);

  return metrics;
}
