import { useEffect, useState } from 'react';
import type { ViewportMetrics } from '../types/layout';
import { getViewportMetrics } from '../utils/responsive';

function readWindowWidth(): number {
  if (typeof window === 'undefined') {
    return 1440;
  }
  return window.innerWidth;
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
      const next = getViewportMetrics(window.innerWidth);
      setMetrics((prev) =>
        prev.width === next.width && prev.breakpoint === next.breakpoint
          ? prev
          : next,
      );
    };

    window.addEventListener('resize', handleResize, { passive: true });
    return () => {
      window.removeEventListener('resize', handleResize);
    };
  }, []);

  return metrics;
}
