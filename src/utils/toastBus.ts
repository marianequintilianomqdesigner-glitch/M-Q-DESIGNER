export type ToastTone = 'success' | 'error' | 'info' | 'warning';

export interface ToastItem {
  readonly id: string;
  readonly tone: ToastTone;
  readonly message: string;
  readonly title?: string;
  readonly actionLabel?: string;
  readonly onAction?: () => void;
  readonly durationMs: number;
  readonly createdAt: number;
}

export interface ToastOptions {
  readonly title?: string;
  readonly durationMs?: number;
  readonly actionLabel?: string;
  readonly onAction?: () => void;
  readonly dedupeKey?: string;
}

type ToastListener = (items: readonly ToastItem[]) => void;

const MAX_CONCURRENT_TOASTS = 2;
const DEDUPE_WINDOW_MS = 1800;

const DEFAULT_DURATION_BY_TONE: Record<ToastTone, number> = {
  success: 3200,
  info: 3400,
  warning: 4600,
  error: 5400,
};

let toasts: ToastItem[] = [];
const listeners = new Set<ToastListener>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const recentKeys = new Map<string, number>();

function emit(): void {
  const snapshot = [...toasts];
  for (const listener of listeners) {
    listener(snapshot);
  }
}

export function dismissToast(id: string): void {
  const timer = timers.get(id);
  if (timer) {
    clearTimeout(timer);
    timers.delete(id);
  }
  const prevLen = toasts.length;
  toasts = toasts.filter((item) => item.id !== id);
  if (toasts.length !== prevLen) {
    emit();
  }
}

export function clearAllToasts(): void {
  for (const timer of timers.values()) {
    clearTimeout(timer);
  }
  timers.clear();
  if (toasts.length > 0) {
    toasts = [];
    emit();
  }
}

export function pushToast(
  tone: ToastTone,
  message: string,
  options: ToastOptions = {},
): string | null {
  const trimmed = message.trim();
  if (!trimmed) return null;

  const now = Date.now();
  const dedupeKey = options.dedupeKey ?? `${tone}:${options.title ?? ''}:${trimmed}`;
  const lastSeen = recentKeys.get(dedupeKey);
  if (lastSeen && now - lastSeen < DEDUPE_WINDOW_MS) {
    return null;
  }
  recentKeys.set(dedupeKey, now);

  // Limpa chaves antigas para não acumular memória
  if (recentKeys.size > 40) {
    for (const [k, ts] of recentKeys.entries()) {
      if (now - ts > 10_000) recentKeys.delete(k);
    }
  }

  const id = `mq-toast-${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const durationMs =
    typeof options.durationMs === 'number' && options.durationMs >= 1000
      ? options.durationMs
      : DEFAULT_DURATION_BY_TONE[tone];

  const nextItem: ToastItem = {
    id,
    tone,
    message: trimmed,
    title: options.title?.trim() || undefined,
    actionLabel: options.actionLabel?.trim() || undefined,
    onAction: options.onAction,
    durationMs,
    createdAt: now,
  };

  // Mantém no máximo 2 toasts simultâneos descartando o mais antigo
  while (toasts.length >= MAX_CONCURRENT_TOASTS) {
    const oldest = toasts[0];
    if (oldest) {
      const oldTimer = timers.get(oldest.id);
      if (oldTimer) {
        clearTimeout(oldTimer);
        timers.delete(oldest.id);
      }
      toasts = toasts.slice(1);
    } else {
      break;
    }
  }

  toasts = [...toasts, nextItem];
  emit();

  if (typeof setTimeout === 'function') {
    const timer = setTimeout(() => {
      dismissToast(id);
    }, durationMs);
    timers.set(id, timer);
  }

  return id;
}

export function subscribeToasts(listener: ToastListener): () => void {
  listeners.add(listener);
  listener([...toasts]);
  return () => {
    listeners.delete(listener);
  };
}

export const toast = {
  success: (message: string, options?: ToastOptions) =>
    pushToast('success', message, options),
  error: (message: string, options?: ToastOptions) =>
    pushToast('error', message, options),
  info: (message: string, options?: ToastOptions) =>
    pushToast('info', message, options),
  warning: (message: string, options?: ToastOptions) =>
    pushToast('warning', message, options),
  dismiss: dismissToast,
  clear: clearAllToasts,
};
