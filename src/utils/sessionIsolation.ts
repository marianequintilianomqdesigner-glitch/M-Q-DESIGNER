/**
 * Isolamento absoluto de sessão entre Administrador/Proprietária e Cliente.
 *
 * Responsabilidades:
 * 1. `isClientAllowedNotification`: defesa em profundidade (whitelist/denylist)
 *    que bloqueia 100% das notificações administrativas de chegar ao estado de uma Cliente.
 * 2. `resolveRealtimeSubscriptionsForRole`: define a matriz estrita de tabelas e
 *    filtros Supabase Realtime por papel (Cliente NUNCA assina tabelas administrativas).
 * 3. `shouldRedirectClientFromAdminPath`: guarda de rota que redireciona qualquer Cliente
 *    autenticada tentando acessar `/admin/*` ou `/gestao-mq-privado/*`.
 * 4. `clearAllPrivateSessionData`: limpeza atômica e síncrona de caches em memória,
 *    storages privados, tokens, canais Realtime e estado reativo da interface.
 */

import { clearCachedBearerToken } from './adminAuthHeaders';
import {
  clearPrivateBrowserSessionState,
  type StorageLike,
} from './authBootGate';
import {
  clearSmartDataCache,
  setSmartCacheSessionScope,
} from '../store/smartDataCache';

export const PRIVATE_SESSION_CLEARED_EVENT = 'mq:private-session-cleared';

/**
 * Eventos estritamente exclusivos do Administrador/Proprietária.
 * Alinhado à migration `20261223120000_isolamento_notificacoes_admin_cliente.sql`
 * e às regras de segurança do portal.
 */
export const ADMIN_ONLY_NOTIFICATION_EVENT_TYPES: ReadonlySet<string> = new Set([
  'client_signup_normal',
  'client_signup_preregistration',
  'client_signup_pre_registration',
  'preregistration_created',
  'pre_registration_created',
  'pre_registration_claimed',
  'pre_registration_completed',
  'admin_pendency_after_service_end',
  'admin_pendency_reminder',
  'client_pendency_deleted_by_client',
  'admin_invite_created',
  'admin_invite_sent',
  'admin_invite_accepted',
  'admin_invite_revoked',
  'admin_invite_expired',
  'client_review_submitted',
  'supabase_backup_completed',
  'supabase_backup_failed',
  'supabase_backup_warning',
  'system_backup_completed',
  'system_backup_failed',
  'client_blocked_admin_notice',
  'client_banned_admin_notice',
  'client_unblocked_admin_notice',
  'appointment_created_by_admin',
  'account_deleted_archived',
  'client_account_deleted_messages',
  'inventory_low_stock',
  'bot_health_alert',
  'whatsapp_login_code',
  'whatsapp_verification',
  'admin_login_code',
  'admin_2fa_code',
]);

const ADMIN_ONLY_NOTIFICATION_PREFIXES: readonly string[] = [
  'client_signup_',
  'preregistration_',
  'pre_registration_',
  'admin_pendency_',
  'admin_invite_',
  'supabase_backup_',
  'system_backup_',
  'whatsapp_login',
  'whatsapp_verification',
  'admin_2fa',
];

export interface NotificationFilterableLike {
  readonly recipientRole?: string | null;
  readonly recipient_role?: string | null;
  readonly recipientUserId?: string | null;
  readonly recipient_user_id?: string | null;
  readonly eventType?: string | null;
  readonly event_type?: string | null;
  readonly metadata?: Readonly<Record<string, unknown>> | null;
}

/**
 * Defensa em profundidade para o Portal da Cliente:
 * retorna `true` SOMENTE se a notificação pertencer explicitamente ao papel `'client'`,
 * NÃO for de nenhum tipo administrativo e (quando `currentUserId` for informado)
 * estiver endereçada exatamente ao `currentUserId` logado.
 */
export function isClientAllowedNotification(
  item: NotificationFilterableLike | null | undefined,
  currentUserId?: string | null,
): boolean {
  if (!item || typeof item !== 'object') return false;

  const rawRole = String(
    item.recipientRole ?? item.recipient_role ?? '',
  )
    .trim()
    .toLowerCase();

  // Bloqueia qualquer notificação de admin/owner ou broadcast genérico ('all', '', etc.)
  if (rawRole !== 'client') {
    return false;
  }

  const rawEventType = String(item.eventType ?? item.event_type ?? '')
    .trim()
    .toLowerCase();

  if (rawEventType) {
    if (ADMIN_ONLY_NOTIFICATION_EVENT_TYPES.has(rawEventType)) {
      return false;
    }
    if (
      ADMIN_ONLY_NOTIFICATION_PREFIXES.some((prefix) =>
        rawEventType.startsWith(prefix),
      )
    ) {
      return false;
    }
    if (
      rawEventType.endsWith('_admin_notice') ||
      rawEventType.includes('admin_pendency') ||
      rawEventType.includes('client_signup') ||
      rawEventType.includes('preregistration') ||
      rawEventType.includes('pre_registration') ||
      rawEventType.includes('admin_invite') ||
      rawEventType.includes('supabase_backup') ||
      rawEventType.includes('system_backup')
    ) {
      return false;
    }
  }

  const normalizedCurrentUserId =
    typeof currentUserId === 'string' && currentUserId.trim()
      ? currentUserId.trim()
      : null;

  if (normalizedCurrentUserId) {
    const rawRecipientId =
      typeof item.recipientUserId === 'string' && item.recipientUserId.trim()
        ? item.recipientUserId.trim()
        : typeof item.recipient_user_id === 'string' &&
            item.recipient_user_id.trim()
          ? item.recipient_user_id.trim()
          : null;

    // Nunca aceita recipient_user_id nulo nem de outra usuária no fluxo da Cliente
    if (!rawRecipientId || rawRecipientId !== normalizedCurrentUserId) {
      return false;
    }
  }

  return true;
}

/**
 * Tabelas estritamente administrativas — NUNCA assinadas em Realtime por Cliente.
 */
export const ADMIN_ONLY_REALTIME_TABLES = [
  'admin_notifications',
  'admin_pendencies',
  'pre_registered_clients',
  'admin_invites',
  'cash_transactions',
  'system_backup_logs',
  'bot_health_state',
  'gmail_push_bot_queue',
  'inventory_items',
  'business_goals',
] as const;

export const ADMIN_REALTIME_MONITORED_TABLES = [
  'appointments',
  'payments',
  'cash_transactions',
  'admin_pendencies',
  'appointment_renewal_requests',
  'services',
  'profiles',
  'pre_registered_clients',
  'direct_messages',
  'direct_conversations',
  'notification_events',
  'waitlist_entries',
  'bot_health_state',
  'gmail_push_bot_queue',
  'client_experience_config',
  'loyalty_transactions',
  'reviews',
  'inventory_items',
  'business_goals',
] as const;

export interface RealtimeTableSubscriptionSpec {
  readonly table: string;
  readonly filter?: string;
}

/**
 * Resolve estritamente quais tabelas e filtros Supabase Realtime cada papel pode assinar.
 * - `owner` / `admin`: monitora tabelas operacionais do estúdio.
 * - `client`: monitora APENAS registros filtrados pelo próprio `userId` + catálogo público.
 * - Sem papel ou sem `userId`: retorna lista vazia (ZERO canais abertos).
 */
export function resolveRealtimeSubscriptionsForRole(
  role: string | null | undefined,
  userId: string | null | undefined,
): readonly RealtimeTableSubscriptionSpec[] {
  const normalizedRole = typeof role === 'string' ? role.trim().toLowerCase() : '';
  const normalizedUserId =
    typeof userId === 'string' && userId.trim() ? userId.trim() : null;

  if (!normalizedRole || !normalizedUserId) {
    return [];
  }

  if (normalizedRole === 'owner' || normalizedRole === 'admin') {
    return ADMIN_REALTIME_MONITORED_TABLES.map((table) => ({ table }));
  }

  if (normalizedRole === 'client') {
    return [
      { table: 'appointments', filter: `client_id=eq.${normalizedUserId}` },
      { table: 'payments', filter: `client_id=eq.${normalizedUserId}` },
      {
        table: 'appointment_renewal_requests',
        filter: `client_id=eq.${normalizedUserId}`,
      },
      {
        table: 'notification_events',
        filter: `recipient_user_id=eq.${normalizedUserId}`,
      },
      { table: 'profiles', filter: `id=eq.${normalizedUserId}` },
      {
        table: 'direct_conversations',
        filter: `client_id=eq.${normalizedUserId}`,
      },
      { table: 'waitlist_entries', filter: `client_id=eq.${normalizedUserId}` },
      {
        table: 'loyalty_transactions',
        filter: `client_id=eq.${normalizedUserId}`,
      },
      // Catálogo e configurações públicas somente leitura (sem dados privados)
      { table: 'services' },
      { table: 'client_experience_config' },
      { table: 'reviews' },
    ];
  }

  return [];
}

/**
 * Retorna `true` se uma Cliente autenticada tentar navegar diretamente para uma rota
 * administrativa (`/admin/*` ou `/gestao-mq-privado/*`), exigindo redirecionamento imediato.
 */
export function shouldRedirectClientFromAdminPath(
  role: string | null | undefined,
  pathname: string | null | undefined,
): boolean {
  const normalizedRole = typeof role === 'string' ? role.trim().toLowerCase() : '';
  if (normalizedRole !== 'client') return false;

  const cleanPath = (pathname ?? '').trim().toLowerCase().replace(/\/+$/, '') || '/';
  return (
    cleanPath === '/admin' ||
    cleanPath.startsWith('/admin/') ||
    cleanPath === '/gestao-mq-privado' ||
    cleanPath.startsWith('/gestao-mq-privado/')
  );
}

export interface ClearAllPrivateSessionDataOptions {
  readonly includePublicCache?: boolean;
  readonly preserveSupabaseAuthToken?: boolean;
  readonly resetScope?: boolean;
  readonly supabaseClient?: { removeAllChannels?: () => unknown } | null;
  readonly localStorageRef?: StorageLike | null;
  readonly sessionStorageRef?: StorageLike | null;
}

/**
 * Limpeza atômica e síncrona de todos os dados privados da sessão anterior:
 * - Zera `smartDataCache` (mantendo apenas `public:` salvo indicação explícita) e `queryCache`.
 * - Limpa chaves privadas de `localStorage` e `sessionStorage` (notificações, pendências, filtros admin, hints).
 * - Limpa cache em memória do Bearer token.
 * - Fecha e remove todos os canais Supabase Realtime ativos (`removeAllChannels()`).
 * - Emite `PRIVATE_SESSION_CLEARED_EVENT` para zerar estados React montados imediatamente.
 */
export function clearAllPrivateSessionData(
  options: ClearAllPrivateSessionDataOptions = {},
): void {
  const includePublic = options.includePublicCache === true;

  clearSmartDataCache({ includePublic });
  if (options.resetScope !== false) {
    setSmartCacheSessionScope(null, null);
  }

  clearPrivateBrowserSessionState(
    options.localStorageRef,
    options.sessionStorageRef,
    { preserveSupabaseAuthToken: options.preserveSupabaseAuthToken === true },
  );
  clearCachedBearerToken();

  if (options.supabaseClient?.removeAllChannels) {
    try {
      void options.supabaseClient.removeAllChannels();
    } catch {
      // Ignora erro ao desconectar canais Realtime já encerrados
    }
  }

  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(new CustomEvent(PRIVATE_SESSION_CLEARED_EVENT));
    } catch {
      // Ignora erro de despacho em ambientes sem CustomEvent
    }
  }
}

export function subscribePrivateSessionCleared(
  listener: () => void,
): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const handler = () => listener();
  window.addEventListener(PRIVATE_SESSION_CLEARED_EVENT, handler);
  return () => {
    window.removeEventListener(PRIVATE_SESSION_CLEARED_EVENT, handler);
  };
}
