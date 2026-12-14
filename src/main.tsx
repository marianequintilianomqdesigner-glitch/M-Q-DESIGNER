import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import { AppErrorBoundary } from './components/common/AppErrorBoundary.tsx';
import { ToastProvider } from './components/ui/ToastProvider.tsx';
import { initGlobalPwaListeners } from './utils/pwaRuntime.ts';
import './index.css';

// Captura `beforeinstallprompt` e `appinstalled` antes da tela de abertura (Splash)
initGlobalPwaListeners();

// Recuperação automática caso um chunk antigo expire após atualização em produção
if (typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', (event) => {
    event.preventDefault();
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
  createRoot(container).render(
    <AppErrorBoundary>
      <ToastProvider>
        <App />
      </ToastProvider>
    </AppErrorBoundary>,
  );
}
