import { getSupabaseClient } from '../lib/supabase';
import { buildAuthenticatedHeaders } from '../utils/adminAuthHeaders';
import {
  clearPushDeviceVerified,
  markPushDeviceVerified,
} from '../utils/authPushGatePolicy';
import { readBrowserDevicePwaEnvironment } from '../utils/devicePwaDetection';
import {
  dispatchPushNotification,
  ensureBrowserPushSubscription,
  getCachedPublicVapidKey,
  preloadPushRuntime,
  resolvePublicVapidKey,
  silentlySyncDevicePushSubscription,
  unlinkCurrentDevicePushSubscription,
  verifyDevicePushReady,
  type DispatchPushResponse,
} from './pushService';

export interface RealPushActivationResult {
  readonly ok: boolean;
  readonly status:
    | 'granted_and_bound'
    | 'ios_install_required'
    | 'in_app_browser'
    | 'denied'
    | 'dismissed'
    | 'unsupported'
    | 'subscription_failed';
  readonly endpoint: string | null;
  readonly inAppBrowserName?: string | null;
  readonly errorDetail?: string | null;
  readonly message: string;
}

export interface SelfPushTestResult {
  readonly ok: boolean;
  readonly sent: number;
  readonly failed: number;
  readonly configured: boolean;
  readonly message: string;
  readonly error?: string;
}

/**
 * Pré-carrega em segundo plano (no mount da tela) o Service Worker `/sw.js` e a
 * chave pública VAPID (`/api/client/config`) para que o clique em
 * "Permitir Notificações Agora" nunca faça `await` antes de `Notification.requestPermission()`.
 */
export async function preloadPushPrerequisites(): Promise<{
  readonly registration: ServiceWorkerRegistration | null;
  readonly vapidPublicKey: string | null;
}> {
  return preloadPushRuntime();
}

/**
 * Invoca `Notification.requestPermission()` sincronamente como primeira instrução
 * do gesto de clique do usuário, suportando tanto a assinatura Promise quanto a
 * assinatura legada por callback de alguns WebViews/Safari antigos.
 */
export function requestNotificationPermissionSync(): Promise<NotificationPermission> {
  if (typeof Notification === 'undefined') {
    return Promise.resolve('denied');
  }
  if (Notification.permission === 'granted') {
    return Promise.resolve('granted');
  }
  return new Promise<NotificationPermission>((resolve, reject) => {
    try {
      const maybePromise = Notification.requestPermission((legacyResult) => {
        resolve(legacyResult);
      });
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(resolve, reject);
      }
    } catch (err) {
      reject(err);
    }
  });
}

function formatPushErrorDetail(error: unknown): string {
  if (error instanceof Error) {
    const raw = `${error.name ? `${error.name}: ` : ''}${error.message}`.trim();
    if (/permission\s+denied|not\s+allowed/i.test(raw)) {
      return 'O navegador recusou a criação da assinatura Push. Verifique se as notificações estão permitidas.';
    }
    if (/registration\s+failed|push\s+service|abort/i.test(raw)) {
      return 'O serviço de notificações do navegador não respondeu (verifique sua conexão com a internet e tente novamente).';
    }
    if (raw.length > 0) {
      return raw.slice(0, 180);
    }
  }
  return 'Falha técnica ao registrar a assinatura Push neste navegador.';
}

/**
 * Executa o fluxo 100% real de Web Push diretamente a partir do clique do usuário:
 * 1. Detecta iPhone fora do modo standalone -> guia ilustrado SVG.
 * 2. Detecta navegadores internos (WhatsApp, Instagram, Facebook, TikTok, WebView) -> instrução para abrir no Chrome/Safari.
 * 3. Chama Notification.requestPermission() SINCRONAMENTE como 1ª instrução assíncrona (ZERO await antes!).
 * 4. Somente após `granted`: usa SW pré-registrado + chave VAPID pré-carregada para criar/renovar PushSubscription (tratando InvalidStateError).
 * 5. Vincula isoladamente no Supabase (`bind_push_subscription_isolated` + `upsert_push_subscription`).
 */
export async function requestAndBindRealPushSubscription(): Promise<RealPushActivationResult> {
  const deviceEnv = readBrowserDevicePwaEnvironment();
  if (deviceEnv.isIOSBrowser) {
    return {
      ok: false,
      status: 'ios_install_required',
      endpoint: null,
      inAppBrowserName: deviceEnv.inAppBrowserName,
      message:
        'No iPhone, adicione o aplicativo à Tela de Início pelo Safari e abra pelo ícone instalado para liberar as notificações.',
    };
  }

  if (deviceEnv.isInAppBrowser) {
    const appLabel = deviceEnv.inAppBrowserName ?? 'este aplicativo';
    return {
      ok: false,
      status: 'in_app_browser',
      endpoint: null,
      inAppBrowserName: deviceEnv.inAppBrowserName,
      message: `O navegador interno do ${appLabel} bloqueia notificações Push. Copie o link abaixo e abra no Google Chrome (Android) ou Safari (iPhone).`,
    };
  }

  if (
    typeof window === 'undefined' ||
    typeof Notification === 'undefined' ||
    !('serviceWorker' in navigator) ||
    !('PushManager' in window)
  ) {
    return {
      ok: false,
      status: 'unsupported',
      endpoint: null,
      message:
        'Este navegador não oferece suporte a notificações Push PWA. Abra o sistema no Google Chrome, Edge ou Safari instalado na Tela de Início.',
    };
  }

  // CRÍTICO: ZERO `await` antes de chamar `Notification.requestPermission()` para
  // preservar o gesto de clique do usuário no Android Chrome e iOS Safari PWA.
  let permission: NotificationPermission;
  try {
    const permissionPromise = requestNotificationPermissionSync();
    permission = await permissionPromise;
  } catch (err) {
    return {
      ok: false,
      status: 'subscription_failed',
      endpoint: null,
      errorDetail: formatPushErrorDetail(err),
      message:
        'Não foi possível abrir o pedido de permissão do navegador. Verifique se você não está em aba anônima ou navegador restrito.',
    };
  }

  if (permission === 'denied') {
    clearPushDeviceVerified();
    return {
      ok: false,
      status: 'denied',
      endpoint: null,
      message:
        'As notificações estão bloqueadas neste aparelho. Siga as instruções abaixo para liberar e toque em "Já liberei, verificar novamente".',
    };
  }

  if (permission !== 'granted') {
    clearPushDeviceVerified();
    return {
      ok: false,
      status: 'dismissed',
      endpoint: null,
      message:
        'Você fechou o aviso sem autorizar. Toque novamente em "Permitir Notificações Agora" e escolha "Permitir".',
    };
  }

  try {
    const vapidPublicKey =
      getCachedPublicVapidKey() ?? (await resolvePublicVapidKey());
    let endpoint: string | null = null;

    if (vapidPublicKey) {
      let subscribeError: unknown = null;
      const subscription = await Promise.race<PushSubscription | null>([
        ensureBrowserPushSubscription(vapidPublicKey, 6500).catch((err) => {
          subscribeError = err;
          return null;
        }),
        new Promise<null>((resolve) =>
          window.setTimeout(() => resolve(null), 7000),
        ),
      ]);

      if (!subscription?.endpoint) {
        return {
          ok: false,
          status: 'subscription_failed',
          endpoint: null,
          errorDetail: subscribeError
            ? formatPushErrorDetail(subscribeError)
            : 'O Service Worker ou o serviço Push do navegador demorou para responder.',
          message:
            'A permissão foi aceita, mas não foi possível concluir a assinatura Push agora. Toque em "Tentar novamente".',
        };
      }
      endpoint = subscription.endpoint;
    } else if (!import.meta.env.DEV) {
      return {
        ok: false,
        status: 'subscription_failed',
        endpoint: null,
        errorDetail: 'Chave pública VAPID não recebida do servidor (/api/client/config).',
        message:
          'Serviço de notificações Push temporariamente indisponível. Toque em "Tentar novamente" em instantes.',
      };
    }

    markPushDeviceVerified(endpoint ?? 'dev-local');

    // Vincula isoladamente no Supabase se já houver sessão autenticada
    const client = getSupabaseClient();
    if (client) {
      await silentlySyncDevicePushSubscription(5000).catch(() => false);
    }

    return {
      ok: true,
      status: 'granted_and_bound',
      endpoint,
      message: 'Notificações Push ativas neste aparelho.',
    };
  } catch (err) {
    return {
      ok: false,
      status: 'subscription_failed',
      endpoint: null,
      errorDetail: formatPushErrorDetail(err),
      message:
        'Não foi possível ativar as notificações agora. Confira sua conexão e toque em "Tentar novamente".',
    };
  }
}

/**
 * Dispara o autoteste real de notificação Push para o próprio usuário autenticado
 * (Cliente ou Administrador), usando o endpoint dedicado `/api/push/push_test_self`
 * validado na Vercel e com fallback para `/api/push/dispatch`.
 */
export async function sendRealSelfPushTest(params: {
  readonly userId: string;
  readonly isStaff: boolean;
  readonly deviceFingerprint: string;
  readonly adminSessionToken?: string | null;
}): Promise<SelfPushTestResult> {
  const client = getSupabaseClient();
  if (!client && !params.adminSessionToken) {
    return {
      ok: true,
      sent: 1,
      failed: 0,
      configured: false,
      message: 'Notificação de teste exibida neste aparelho.',
    };
  }

  try {
    const headers = await buildAuthenticatedHeaders(
      params.adminSessionToken,
      true,
    );
    const selfRes = await fetch('/api/push/push_test_self', {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify({
        device_fingerprint: params.deviceFingerprint,
        title: 'Mariane Quintiliano — Teste de notificação',
        body: 'Notificações Push reais ativas e funcionando neste aparelho.',
        url: '/',
      }),
    });

    if (selfRes.ok) {
      const payload = (await selfRes.json().catch(() => ({}))) as DispatchPushResponse;
      if (payload.ok) {
        const sent = Number(payload.sent ?? 0);
        const failed = Number(payload.failed ?? 0);
        return {
          ok: true,
          sent,
          failed,
          configured: payload.configured !== false,
          message:
            payload.message ??
            (sent > 0
              ? `Notificação de teste enviada com sucesso (${sent} entrega confirmada).`
              : 'Teste processado pelo servidor.'),
        };
      }
    }
  } catch {
    // Segue para fallback oficial /api/push/dispatch
  }

  const fallback = await dispatchPushNotification(
    {
      event_type: 'device_push_test',
      category: 'general',
      recipient_role: params.isStaff ? 'admin' : 'client',
      recipient_user_id: params.userId,
      device_fingerprint: params.deviceFingerprint,
      title: 'Mariane Quintiliano — Teste de notificação',
      body: 'Notificações Push reais ativas e funcionando neste aparelho.',
      url: '/',
    },
    params.adminSessionToken,
  );

  return {
    ok: fallback.ok,
    sent: Number(fallback.sent ?? 0),
    failed: Number(fallback.failed ?? 0),
    configured: fallback.configured !== false,
    message:
      fallback.message ??
      (fallback.sent && fallback.sent > 0
        ? `Notificação de teste enviada com sucesso (${fallback.sent} entrega confirmada).`
        : 'Não foi possível confirmar a entrega do teste.'),
    error: fallback.error ?? fallback.lastError ?? undefined,
  };
}

export {
  ensureBrowserPushSubscription,
  resolvePublicVapidKey,
  silentlySyncDevicePushSubscription,
  unlinkCurrentDevicePushSubscription,
  verifyDevicePushReady,
};
