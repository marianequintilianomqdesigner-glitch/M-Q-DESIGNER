import { useCallback, useEffect, useRef, useState } from 'react';
import { getSupabaseClient } from '../lib/supabase';
import {
  applyTypingSignal,
  DIRECT_TYPING_CHANNEL_NAME,
  DIRECT_TYPING_LOCAL_CHANNEL,
  pruneExpiredTypingEntries,
  shouldEmitTypingHeartbeat,
  TYPING_IDLE_TIMEOUT_MS,
  type TypingActorRole,
  type TypingSignalPayload,
  type TypingStateMap,
} from '../utils/typingIndicator';

interface UseDirectTypingOptions {
  readonly viewerRole: TypingActorRole;
  readonly senderName: string;
}

interface EmitTypingTarget {
  readonly conversationId: string | null;
  readonly clientId: string | null;
  readonly adminId: string | null;
}

/**
 * Canal de digitação em tempo real via Supabase Realtime Broadcast (100% gratuito,
 * zero escrita no banco) com ponte local via BroadcastChannel entre abas do mesmo navegador.
 */
export function useDirectTypingIndicator({
  viewerRole,
  senderName,
}: UseDirectTypingOptions) {
  const [typingMap, setTypingMap] = useState<TypingStateMap>({});
  const supaChannelRef = useRef<ReturnType<
    NonNullable<ReturnType<typeof getSupabaseClient>>['channel']
  > | null>(null);
  const supaReadyRef = useRef(false);
  const localChannelRef = useRef<BroadcastChannel | null>(null);
  const lastEmitAtRef = useRef<number>(0);
  const stopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeTargetRef = useRef<EmitTypingTarget | null>(null);

  const handleIncomingSignal = useCallback(
    (raw: unknown) => {
      if (!raw || typeof raw !== 'object') return;
      const obj = raw as Record<string, unknown>;
      const senderRole = obj.senderRole === 'admin' ? 'admin' : obj.senderRole === 'client' ? 'client' : null;
      if (!senderRole) return;
      const signal: TypingSignalPayload = {
        conversationId:
          typeof obj.conversationId === 'string' && obj.conversationId.trim()
            ? obj.conversationId.trim()
            : null,
        clientId:
          typeof obj.clientId === 'string' && obj.clientId.trim()
            ? obj.clientId.trim()
            : null,
        adminId:
          typeof obj.adminId === 'string' && obj.adminId.trim()
            ? obj.adminId.trim()
            : null,
        senderRole,
        senderName: typeof obj.senderName === 'string' ? obj.senderName : '',
        isTyping: Boolean(obj.isTyping),
        sentAt: typeof obj.sentAt === 'number' ? obj.sentAt : Date.now(),
      };
      setTypingMap((prev) => applyTypingSignal(prev, signal, viewerRole));
    },
    [viewerRole],
  );

  const publishSignal = useCallback((payload: TypingSignalPayload) => {
    const channel = supaChannelRef.current;
    if (channel && supaReadyRef.current) {
      void channel
        .send({
          type: 'broadcast',
          event: 'typing',
          payload,
        })
        .catch(() => undefined);
    }

    if (localChannelRef.current) {
      try {
        localChannelRef.current.postMessage(payload);
      } catch {
        // Ignora se a aba já fechou o BroadcastChannel
      }
    }
  }, []);

  const stopTyping = useCallback(
    (explicitTarget?: EmitTypingTarget | null) => {
      if (stopTimerRef.current) {
        clearTimeout(stopTimerRef.current);
        stopTimerRef.current = null;
      }
      const target = explicitTarget ?? activeTargetRef.current;
      if (!target) return;
      activeTargetRef.current = null;
      lastEmitAtRef.current = 0;
      publishSignal({
        conversationId: target.conversationId,
        clientId: target.clientId,
        adminId: target.adminId,
        senderRole: viewerRole,
        senderName,
        isTyping: false,
        sentAt: Date.now(),
      });
    },
    [publishSignal, senderName, viewerRole],
  );

  const notifyTyping = useCallback(
    (target: EmitTypingTarget, hasContent: boolean) => {
      if (!hasContent) {
        stopTyping(target);
        return;
      }

      const prevTarget = activeTargetRef.current;
      const targetChanged =
        prevTarget &&
        (prevTarget.conversationId !== target.conversationId ||
          prevTarget.clientId !== target.clientId ||
          prevTarget.adminId !== target.adminId);
      if (targetChanged && prevTarget) {
        stopTyping(prevTarget);
      }

      activeTargetRef.current = target;
      const now = Date.now();
      if (shouldEmitTypingHeartbeat(lastEmitAtRef.current, now)) {
        lastEmitAtRef.current = now;
        publishSignal({
          conversationId: target.conversationId,
          clientId: target.clientId,
          adminId: target.adminId,
          senderRole: viewerRole,
          senderName,
          isTyping: true,
          sentAt: now,
        });
      }

      if (stopTimerRef.current) {
        clearTimeout(stopTimerRef.current);
      }
      stopTimerRef.current = setTimeout(() => {
        stopTyping(target);
      }, TYPING_IDLE_TIMEOUT_MS - 400);
    },
    [publishSignal, senderName, stopTyping, viewerRole],
  );

  useEffect(() => {
    const client = getSupabaseClient();
    const channel = client
      ? client
          .channel(DIRECT_TYPING_CHANNEL_NAME, {
            config: { broadcast: { self: false } },
          })
          .on('broadcast', { event: 'typing' }, ({ payload }) => {
            handleIncomingSignal(payload);
          })
          .subscribe((status) => {
            supaReadyRef.current = status === 'SUBSCRIBED';
          })
      : null;

    supaChannelRef.current = channel;

    let localBc: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        localBc = new BroadcastChannel(DIRECT_TYPING_LOCAL_CHANNEL);
        localBc.onmessage = (event) => {
          handleIncomingSignal(event.data);
        };
        localChannelRef.current = localBc;
      } catch {
        localChannelRef.current = null;
      }
    }

    const pruneInterval = setInterval(() => {
      setTypingMap((prev) => pruneExpiredTypingEntries(prev));
    }, 1000);

    return () => {
      clearInterval(pruneInterval);
      if (stopTimerRef.current) {
        clearTimeout(stopTimerRef.current);
        stopTimerRef.current = null;
      }
      if (activeTargetRef.current) {
        const target = activeTargetRef.current;
        activeTargetRef.current = null;
        publishSignal({
          conversationId: target.conversationId,
          clientId: target.clientId,
          adminId: target.adminId,
          senderRole: viewerRole,
          senderName,
          isTyping: false,
          sentAt: Date.now(),
        });
      }
      supaReadyRef.current = false;
      supaChannelRef.current = null;
      if (client && channel) {
        void client.removeChannel(channel);
      }
      if (localBc) {
        try {
          localBc.close();
        } catch {
          // ignore
        }
        localChannelRef.current = null;
      }
    };
  }, [handleIncomingSignal, publishSignal, senderName, viewerRole]);

  return {
    typingMap,
    notifyTyping,
    stopTyping,
  };
}
