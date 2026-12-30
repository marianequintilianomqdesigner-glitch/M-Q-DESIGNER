import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { AppErrorBoundary } from './components/common/AppErrorBoundary.tsx';
import { ToastProvider } from './components/ui/ToastProvider.tsx';
import { initPwaSelfHeal } from './utils/pwaSelfHeal.ts';
import { initAppAutoUpdater } from './utils/appAutoUpdater.ts';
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

// Blindagem anti ERR_FAILED: registro do SW sem cache de atualização,
// auto-heal silencioso em erro de chunk e SKIP_WAITING quando houver
// nova versão aguardando. Ver src/utils/pwaSelfHeal.ts.
try {
  initPwaSelfHeal();
} catch {
  // Não bloqueia inicialização em ambientes restritos
}

// Motor global de auto-atualização inteligente (Desktop e Mobile PWA)
// compara /version.json (buildId) sem apagar sessão nem assinatura Push.
try {
  initAppAutoUpdater();
} catch {
  // Não bloqueia inicialização em ambientes restritos
}

if (typeof window !== 'undefined') {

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

  // O registro em produção do `/sw.js` acontece em initPwaSelfHeal():
  // scope `/`, updateViaCache none, update ao abrir e ao voltar ao app.
}

const container = document.getElementById('root');
if (container) {
  const win = window as Window & { __MQ_APP_MOUNTED__?: boolean };
  win.__MQ_APP_MOUNTED__ = true;
  try {
    window.sessionStorage.removeItem('mq_boot_recover_v1');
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
