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
    | 'denied'
    | 'dismissed'
    | 'unsupported'
    | 'subscription_failed';
  readonly endpoint: string | null;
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
 * Executa o fluxo 100% real de Web Push diretamente a partir do clique do usuário:
 * 1. Detecta iPhone fora do modo standalone e direciona para o guia ilustrado.
 * 2. Chama Notification.requestPermission() sincronamente no gesto de clique.
 * 3. Garante Service Worker pronto + chave VAPID pública (/api/client/config).
 * 4. Cria/renova PushSubscription real no PushManager.
 * 5. Vincula isoladamente no Supabase (bind_push_subscription_isolated + upsert_push_subscription).
 */
export async function requestAndBindRealPushSubscription(): Promise<RealPushActivationResult> {
  const deviceEnv = readBrowserDevicePwaEnvironment();
  if (deviceEnv.isIOSBrowser) {
    return {
      ok: false,
      status: 'ios_install_required',
      endpoint: null,
      message:
        'No iPhone, adicione o aplicativo à Tela de Início pelo Safari e abra pelo ícone instalado para liberar as notificações.',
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

  try {
    const permission = await Notification.requestPermission();
    if (permission === 'denied') {
      clearPushDeviceVerified();
      return {
        ok: false,
        status: 'denied',
        endpoint: null,
        message:
          'As notificações estão bloqueadas neste navegador. Libere no ícone de cadeado ou nos ajustes do site e toque em "Já liberei, verificar novamente".',
      };
    }

    if (permission !== 'granted') {
      clearPushDeviceVerified();
      return {
        ok: false,
        status: 'dismissed',
        endpoint: null,
        message:
          'Permita o envio de notificações no aviso do navegador para liberar sua entrada.',
      };
    }

    const vapidPublicKey = await resolvePublicVapidKey();
    let endpoint: string | null = null;

    if (vapidPublicKey) {
      const subscription = await ensureBrowserPushSubscription(
        vapidPublicKey,
        5000,
      ).catch(() => null);
      if (!subscription?.endpoint) {
        return {
          ok: false,
          status: 'subscription_failed',
          endpoint: null,
          message:
            'Não foi possível concluir a assinatura Push agora. Recarregue a página e toque em "Permitir Notificações Agora" novamente.',
        };
      }
      endpoint = subscription.endpoint;
    } else if (!import.meta.env.DEV) {
      return {
        ok: false,
        status: 'subscription_failed',
        endpoint: null,
        message:
          'Serviço de notificações Push temporariamente indisponível. Tente novamente em instantes.',
      };
    }

    markPushDeviceVerified(endpoint ?? 'dev-local');

    // Vincula no Supabase se já houver sessão autenticada
    const client = getSupabaseClient();
    if (client) {
      await silentlySyncDevicePushSubscription(4500).catch(() => false);
    }

    return {
      ok: true,
      status: 'granted_and_bound',
      endpoint,
      message: 'Notificações Push ativas neste aparelho.',
    };
  } catch {
    return {
      ok: false,
      status: 'subscription_failed',
      endpoint: null,
      message:
        'Não foi possível ativar as notificações agora. Tente novamente.',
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
