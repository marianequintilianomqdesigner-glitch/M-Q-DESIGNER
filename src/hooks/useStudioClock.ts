import { useEffect, useMemo, useState } from 'react';
import {
  formatStudioClockTime,
  formatStudioTimestampBR,
  formatStudioWeekdayAndDate,
  getLocalIsoDate,
  getManausMinutesNow,
} from '../utils/scheduling';

export interface StudioClockSnapshot {
  readonly nowMs: number;
  readonly todayIso: string;
  readonly timeLabel: string;
  readonly weekdayAndDateLabel: string;
  readonly fullTimestampLabel: string;
  readonly minutesNow: number;
}

/**
 * Relógio e calendário sincronizados em tempo real com o fuso oficial do estúdio
 * (`America/Manaus`), detectando virada de meia-noite e retorno de aba automaticamente.
 */
export function useStudioClock(intervalMs = 15_000): StudioClockSnapshot {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    const syncNow = () => setNowMs(Date.now());
    const timer = window.setInterval(syncNow, intervalMs);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        syncNow();
      }
    };

    window.addEventListener('focus', syncNow);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', syncNow);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [intervalMs]);

  return useMemo(() => {
    const date = new Date(nowMs);
    return {
      nowMs,
      todayIso: getLocalIsoDate(date),
      timeLabel: formatStudioClockTime(date),
      weekdayAndDateLabel: formatStudioWeekdayAndDate(date),
      fullTimestampLabel: formatStudioTimestampBR(date),
      minutesNow: getManausMinutesNow(date),
    };
  }, [nowMs]);
}
