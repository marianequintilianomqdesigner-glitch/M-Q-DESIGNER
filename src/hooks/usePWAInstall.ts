import { useEffect, useState } from 'react';
import {
  clearCapturedDeferredPrompt,
  getCapturedDeferredPrompt,
  initGlobalPwaListeners,
  PWA_STATE_CHANGE_EVENT,
  readLiveStandaloneMode,
  type DeferredInstallPromptEvent,
} from '../utils/pwaRuntime';

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] =
    useState<DeferredInstallPromptEvent | null>(() =>
      getCapturedDeferredPrompt(),
    );
  const [isInstalled, setIsInstalled] = useState<boolean>(() =>
    readLiveStandaloneMode(),
  );
  const [isIOS, setIsIOS] = useState(false);

  useEffect(() => {
    initGlobalPwaListeners();

    const syncState = () => {
      const standalone = readLiveStandaloneMode();
      const prompt = getCapturedDeferredPrompt();
      setDeferredPrompt(prompt);
      setIsInstalled(standalone && !prompt);
    };

    syncState();

    const userAgent = window.navigator.userAgent.toLowerCase();
    setIsIOS(/iphone|ipad|ipod/.test(userAgent));

    window.addEventListener(PWA_STATE_CHANGE_EVENT, syncState);
    return () => {
      window.removeEventListener(PWA_STATE_CHANGE_EVENT, syncState);
    };
  }, []);

  const install = async (): Promise<boolean> => {
    const promptEvent = deferredPrompt ?? getCapturedDeferredPrompt();
    if (!promptEvent) {
      return false;
    }
    await promptEvent.prompt();
    const { outcome } = await promptEvent.userChoice;
    clearCapturedDeferredPrompt();
    setDeferredPrompt(null);
    if (outcome === 'accepted') {
      setIsInstalled(true);
      return true;
    }
    return false;
  };

  return {
    isInstallable: deferredPrompt !== null,
    isInstalled,
    isIOS,
    install,
  };
}
