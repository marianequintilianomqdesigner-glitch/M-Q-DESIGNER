import { useCallback, useEffect, useState } from 'react';
import {
  readBrowserIosPwaEnvironment,
  readStoredIosChannelPreference,
  saveIosChannelPreference,
  type IosPreferredChannel,
  type IosPwaEnvironment,
} from '../utils/iosPwaDetection';

interface UseIosPwaDetectorOptions {
  readonly autoOpenOnIosBrowser?: boolean;
  readonly userId?: string | null;
}

export function useIosPwaDetector(options?: UseIosPwaDetectorOptions) {
  const [env, setEnv] = useState<IosPwaEnvironment>(() =>
    readBrowserIosPwaEnvironment(),
  );
  const [preferredChannel, setPreferredChannel] =
    useState<IosPreferredChannel | null>(() => readStoredIosChannelPreference());
  const [modalOpen, setModalOpen] = useState<boolean>(() => {
    if (!options?.autoOpenOnIosBrowser) return false;
    const current = readBrowserIosPwaEnvironment();
    if (!current.isIosBrowser) return false;
    // Em modo preview explícito (?previewIos=1), abre automaticamente para validação
    if (current.isPreviewOverride) return true;
    // Se já escolheu Gmail antes, não interrompe toda hora (mantém botão no topo)
    return readStoredIosChannelPreference() !== 'gmail';
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mq = window.matchMedia('(display-mode: standalone)');
    const sync = () => {
      const next = readBrowserIosPwaEnvironment();
      setEnv(next);
      if (next.isIosStandalone) {
        setModalOpen(false);
      }
    };
    mq.addEventListener?.('change', sync);
    return () => {
      mq.removeEventListener?.('change', sync);
    };
  }, []);

  const openModal = useCallback(() => {
    setModalOpen(true);
  }, []);

  const closeModal = useCallback(() => {
    setModalOpen(false);
  }, []);

  const chooseChannel = useCallback(
    async (channel: IosPreferredChannel) => {
      setPreferredChannel(channel);
      await saveIosChannelPreference(channel, options?.userId ?? null);
    },
    [options?.userId],
  );

  return {
    ...env,
    preferredChannel,
    modalOpen,
    openModal,
    closeModal,
    chooseChannel,
  };
}
