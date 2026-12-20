import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import { AppErrorBoundary } from './components/common/AppErrorBoundary.tsx';
import { ToastProvider } from './components/ui/ToastProvider.tsx';
import { initGlobalPwaListeners } from './utils/pwaRuntime.ts';
import { installGlobalApiCsrfInterceptor } from './lib/apiFetch.ts';
import './index.css';

// Garante cabeçalho anti-CSRF X-Requested-With: MQ-App em todas as chamadas /api/*
try {
  installGlobalApiCsrfInterceptor();
} catch {
  // Não bloqueia inicialização em ambientes restritos
}

// Captura `beforeinstallprompt` e `appinstalled` antes da tela de abertura (Splash)
try {
  initGlobalPwaListeners();
} catch {
  // Não bloqueia inicialização em ambientes restritos
}

const VITE_PRELOAD_RELOAD_KEY = 'mq_vite_preload_reload_v1';

// Recuperação automática (1 vez por sessão) caso um chunk antigo expire após atualização em produção
if (typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', (event) => {
    event.preventDefault();
    try {
      if (window.sessionStorage.getItem(VITE_PRELOAD_RELOAD_KEY) === '1') {
        return;
      }
      window.sessionStorage.setItem(VITE_PRELOAD_RELOAD_KEY, '1');
    } catch {
      // Segue com recarregamento único
    }
    window.location.reload();
  });

  // Limpa qualquer Service Worker de desenvolvimento residual que possa travar o preview no Desktop
  if (import.meta.env.DEV && 'serviceWorker' in navigator) {
    try {
      void navigator.serviceWorker
        .getRegistrations()
        .then((registrations) => {
          for (const reg of registrations) {
            void reg.unregister();
          }
        })
        .catch(() => null);
    } catch {
      // Ignora restrições de iframe/sandbox
    }
  }

  // Registra o Service Worker do PWA apenas em produção e fora de iframes restritos
  if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    try {
      const isTopLevel = window.self === window.top;
      if (isTopLevel) {
        const hadExistingController = Boolean(navigator.serviceWorker.controller);
        let reloadedForSwUpdate = false;
        if (hadExistingController) {
          navigator.serviceWorker.addEventListener('controllerchange', () => {
            if (reloadedForSwUpdate) return;
            reloadedForSwUpdate = true;
            window.location.reload();
          });
        }
        registerSW({ immediate: true });
      }
    } catch {
      // Ignora restrições de sandbox/terceiros sem bloquear a interface
    }
  }
}

const container = document.getElementById('root');
if (container) {
  const win = window as Window & { __MQ_APP_MOUNTED__?: boolean };
  win.__MQ_APP_MOUNTED__ = true;
  try {
    window.sessionStorage.removeItem('mq_boot_recover_v1');
    window.sessionStorage.removeItem(VITE_PRELOAD_RELOAD_KEY);
    const currentUrl = new URL(window.location.href);
    if (currentUrl.searchParams.has('__mq_boot')) {
      currentUrl.searchParams.delete('__mq_boot');
      window.history.replaceState(
        null,
        '',
        `${currentUrl.pathname}${currentUrl.search}${currentUrl.hash}`,
      );
    }
  } catch {
    // Ignora restrições de storage/history
  }

  createRoot(container).render(
    <AppErrorBoundary>
      <ToastProvider>
        <App />
      </ToastProvider>
    </AppErrorBoundary>,
  );
}
