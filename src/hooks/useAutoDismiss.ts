import { useEffect, useRef } from 'react';
import {
  buildAutoDismissKey,
  resolveAutoDismissMs,
} from '../utils/autoDismiss';

/**
 * Fecha automaticamente qualquer mensagem de feedback, sucesso, alerta/pendência
 * ou erro após o intervalo adequado, garantindo que avisos nunca fiquem presos
 * na tela indefinidamente.
 */
export function useAutoDismiss<T>(
  value: T,
  onClear: () => void,
  durationMs?: number,
): void {
  const onClearRef = useRef(onClear);
  onClearRef.current = onClear;

  const key = buildAutoDismissKey(value);
  const timeoutMs = resolveAutoDismissMs(value, durationMs);

  useEffect(() => {
    if (!key || timeoutMs === null) {
      return;
    }

    const timer = window.setTimeout(() => {
      onClearRef.current();
    }, timeoutMs);

    return () => {
      window.clearTimeout(timer);
    };
  }, [key, timeoutMs]);
}
