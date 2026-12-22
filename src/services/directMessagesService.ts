import { bootstrapSupabaseClient, getSupabaseClient } from '../lib/supabase';
import { translateSupabaseError } from '../lib/safeSupabaseCall';
import { buildAuthenticatedHeaders } from '../utils/adminAuthHeaders';
import { extractApiErrorMessage, readApiJsonSafe } from '../utils/apiError';
import { validateDirectMessageContent } from '../utils/messaging';
import { triggerGmailPushBotEvent } from './gmailPushBotService';
import { triggerBotWorkerSilently } from './studioRetentionService';

export interface SelectableClientItem {
  readonly id: string;
  readonly fullName: string;
  readonly email: string;
  readonly phone: string;
  readonly cpf: string;
  readonly role: 'client';
  readonly accountStatus: string;
  readonly createdAt: string;
}

export interface AvailableAdminOption {
  readonly id: string;
  readonly fullName: string;
  readonly role: 'owner' | 'admin';
}

export interface DirectConversationSummary {
  readonly id: string;
  readonly clientId: string | null;
  readonly adminId: string;
  readonly counterpartName: string;
  readonly clientAccountDeleted: boolean;
  readonly clientDeletedAt: string | null;
  readonly lastMessagePreview: string | null;
  readonly lastMessageAt: string | null;
  readonly unreadCount: number;
}

export interface PreRegisteredQuickSendItem {
  readonly id: string;
  readonly preClientCode?: string | null;
  readonly firstName: string;
  readonly phone: string | null;
  readonly contactChannel: 'whatsapp' | 'instagram';
  readonly status: string;
  readonly createdAt: string;
  readonly lastAppointment: {
    readonly id: string;
    readonly serviceName: string | null;
    readonly scheduledDate: string | null;
    readonly startTime: string | null;
    readonly status: string | null;
  } | null;
}

export interface DirectMessageItem {
  readonly id: string;
  readonly senderId: string | null;
  readonly senderRole: 'admin' | 'client';
  readonly content: string;
  readonly isReadByRecipient: boolean;
  readonly readAt: string | null;
  readonly createdAt: string;
}

export interface MyConversationsPayload {
  readonly scope: 'staff' | 'client';
  readonly items: DirectConversationSummary[];
  readonly total: number;
  readonly unreadCount: number;
  readonly preRegisteredClients: PreRegisteredQuickSendItem[];
}

export interface ConversationMessagesPayload {
  readonly conversationId: string;
  readonly adminId: string;
  readonly clientId: string | null;
  readonly counterpartName: string;
  readonly clientAccountDeleted: boolean;
  readonly scope: 'staff' | 'client';
  readonly items: DirectMessageItem[];
  readonly total: number;
}

export interface SendDirectMessageResult {
  readonly ok: true;
  readonly conversationId: string;
  readonly messageId: string;
  readonly notificationId: string | null;
  readonly senderRole: 'admin' | 'client';
  readonly content: string;
  readonly createdAt: string;
}

const DIRECT_MESSAGES_EVENT = 'mq:direct-messages-updated';

export function emitDirectMessagesUpdated(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(DIRECT_MESSAGES_EVENT));
    window.dispatchEvent(new CustomEvent('mq:client-messages-updated'));
  }
}

export function subscribeDirectMessagesUpdated(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  window.addEventListener(DIRECT_MESSAGES_EVENT, listener);
  return () => window.removeEventListener(DIRECT_MESSAGES_EVENT, listener);
}

// ---------- Preview Store Determinístico (somente DEV sem Supabase configurado) ----------

interface PreviewMessageStoreItem extends DirectMessageItem {
  deletedForAdmin?: boolean;
  deletedForClient?: boolean;
}

interface PreviewConversationStoreItem {
  id: string;
  clientId: string | null;
  adminId: string;
  clientName: string;
  adminName: string;
  clientAccountDeleted: boolean;
  clientDeletedAt: string | null;
  messages: PreviewMessageStoreItem[];
}

const PREVIEW_ADMINS: AvailableAdminOption[] = [
  { id: 'preview-owner-01', fullName: 'Mariane Quintiliano', role: 'owner' },
  { id: 'preview-admin-02', fullName: 'Camila Atendimento', role: 'admin' },
];

const PREVIEW_SELECTABLE_CLIENTS: SelectableClientItem[] = [
  {
    id: 'preview-client-01',
    fullName: 'Ana Clara Ferreira',
    email: 'ana.clara@exemplo.com',
    phone: '(69) 99911-2233',
    cpf: '123.456.789-01',
    role: 'client',
    accountStatus: 'active',
    createdAt: new Date(Date.now() - 45 * 86400_000).toISOString(),
  },
  {
    id: 'preview-client-02',
    fullName: 'Beatriz Oliveira',
    email: 'beatriz.oliveira@exemplo.com',
    phone: '(69) 99888-4455',
    cpf: '987.654.321-09',
    role: 'client',
    accountStatus: 'active',
    createdAt: new Date(Date.now() - 20 * 86400_000).toISOString(),
  },
  {
    id: 'preview-client-03',
    fullName: 'Juliana Mendes',
    email: 'juliana.mendes@exemplo.com',
    phone: '(69) 99777-3344',
    cpf: '456.789.123-45',
    role: 'client',
    accountStatus: 'active',
    createdAt: new Date(Date.now() - 10 * 86400_000).toISOString(),
  },
];

const previewPreRegisteredList: PreRegisteredQuickSendItem[] = [
  {
    id: 'preview-pre-msg-01',
    preClientCode: 'PRE-1001',
    firstName: 'Larissa',
    phone: '(69) 99210-3344',
    contactChannel: 'whatsapp',
    status: 'pending',
    createdAt: new Date(Date.now() - 2 * 3600_000).toISOString(),
    lastAppointment: {
      id: 'preview-apt-pre-01',
      serviceName: 'Alongamento em Fibra de Vidro',
      scheduledDate: new Date(Date.now() + 86400_000).toISOString().slice(0, 10),
      startTime: '14:30',
      status: 'confirmed',
    },
  },
  {
    id: 'preview-pre-msg-02',
    preClientCode: 'PRE-1002',
    firstName: 'Fernanda',
    phone: null,
    contactChannel: 'instagram',
    status: 'pending',
    createdAt: new Date(Date.now() - 5 * 3600_000).toISOString(),
    lastAppointment: {
      id: 'preview-apt-pre-02',
      serviceName: 'Manutenção com Blindagem',
      scheduledDate: new Date(Date.now() + 2 * 86400_000).toISOString().slice(0, 10),
      startTime: '10:00',
      status: 'confirmed',
    },
  },
];

let previewConversationsStore: PreviewConversationStoreItem[] = [
  {
    id: 'preview-conv-01',
    clientId: 'preview-client-01',
    adminId: 'preview-owner-01',
    clientName: 'Ana Clara Ferreira',
    adminName: 'Mariane Quintiliano',
    clientAccountDeleted: false,
    clientDeletedAt: null,
    messages: [
      {
        id: 'preview-dm-01',
        senderId: 'preview-client-01',
        senderRole: 'client',
        content: 'Olá Mariane! Posso confirmar se o meu horário de amanhã está tudo certo?',
        isReadByRecipient: false,
        readAt: null,
        createdAt: new Date(Date.now() - 45 * 60_000).toISOString(),
      },
      {
        id: 'preview-dm-02',
        senderId: 'preview-owner-01',
        senderRole: 'admin',
        content: 'Oi Ana! Tudo confirmado sim, te espero no horário combinado.',
        isReadByRecipient: true,
        readAt: new Date(Date.now() - 20 * 60_000).toISOString(),
        createdAt: new Date(Date.now() - 25 * 60_000).toISOString(),
      },
    ],
  },
  {
    id: 'preview-conv-deleted',
    clientId: null,
    adminId: 'preview-owner-01',
    clientName: 'Conta excluída pelo cliente',
    adminName: 'Mariane Quintiliano',
    clientAccountDeleted: true,
    clientDeletedAt: new Date(Date.now() - 3 * 86400_000).toISOString(),
    messages: [
      {
        id: 'preview-dm-del-01',
        senderId: 'preview-owner-01',
        senderRole: 'admin',
        content: 'Obrigada pela visita ao estúdio! Qualquer dúvida estamos por aqui.',
        isReadByRecipient: true,
        readAt: new Date(Date.now() - 4 * 86400_000).toISOString(),
        createdAt: new Date(Date.now() - 4 * 86400_000).toISOString(),
      },
    ],
  },
];

async function resolveActiveSupabase() {
  return getSupabaseClient() ?? (await bootstrapSupabaseClient());
}

async function hasSupabaseUserSession(
  client: ReturnType<typeof getSupabaseClient>,
): Promise<boolean> {
  if (!client) return false;
  try {
    const { data } = await client.auth.getSession();
    return Boolean(data.session?.access_token);
  } catch {
    return false;
  }
}

function isPreviewEnvironment(
  client: ReturnType<typeof getSupabaseClient>,
  sessionToken?: string | null,
): boolean {
  return Boolean(import.meta.env.DEV) && !client && !sessionToken;
}

function asObj(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export async function listSelectableClients(
  search = '',
  sessionToken?: string | null,
): Promise<SelectableClientItem[]> {
  const client = await resolveActiveSupabase();
  const q = search.trim().toLowerCase();

  if (isPreviewEnvironment(client, sessionToken)) {
    return PREVIEW_SELECTABLE_CLIENTS.filter(
      (item) =>
        !q ||
        `${item.fullName} ${item.email} ${item.phone} ${item.cpf}`
          .toLowerCase()
          .includes(q),
    );
  }

  if (client && (await hasSupabaseUserSession(client))) {
    const { data, error } = await client.rpc('admin_list_selectable_clients', {
      p_search: search.trim() || null,
    });
    if (!error) {
      const payload = asObj(data);
      if (payload.ok !== false && Array.isArray(payload.items)) {
        return payload.items
          .map((raw) => {
            const row = asObj(raw);
            return {
              id: String(row.id ?? ''),
              fullName: String(row.full_name ?? 'Cliente'),
              email: String(row.email ?? ''),
              phone: String(row.phone ?? ''),
              cpf: String(row.cpf ?? ''),
              role: 'client' as const,
              accountStatus: String(row.account_status ?? 'active'),
              createdAt: String(row.created_at ?? ''),
            };
          })
          .filter((c) => Boolean(c.id) && c.accountStatus === 'active');
      }
    }
  }

  // Fallback autenticado para sessões 2FA administrativas
  const headers = await buildAuthenticatedHeaders(sessionToken, false);
  const res = await fetch('/api/admin/services?resource=clients', {
    method: 'GET',
    credentials: 'same-origin',
    headers,
  });
  const body = await readApiJsonSafe<{
    ok?: boolean;
    clients?: Record<string, unknown>[];
    error?: unknown;
  }>(res);
  if (!res.ok || !body?.ok) {
    throw new Error(
      extractApiErrorMessage(body, 'Não foi possível listar clientes disponíveis.'),
    );
  }

  return (body.clients ?? [])
    .filter((row) => String(row.role ?? '').toLowerCase() === 'client')
    .map((row) => ({
      id: String(row.id ?? ''),
      fullName: String(row.full_name ?? 'Cliente'),
      email: String(row.email ?? ''),
      phone: String(row.phone ?? ''),
      cpf: String(row.cpf ?? ''),
      role: 'client' as const,
      accountStatus: String(row.account_status ?? 'active'),
      createdAt: String(row.created_at ?? ''),
    }))
    .filter(
      (c) =>
        Boolean(c.id) &&
        c.accountStatus === 'active' &&
        (!q ||
          `${c.fullName} ${c.email} ${c.phone} ${c.cpf}`
            .toLowerCase()
            .includes(q)),
    );
}

export async function listAvailableAdminsForClient(): Promise<
  AvailableAdminOption[]
> {
  const client = await resolveActiveSupabase();
  if (isPreviewEnvironment(client, null)) {
    return [...PREVIEW_ADMINS];
  }

  if (!client) return [];

  const { data, error } = await client.rpc('list_available_admins_for_client');
  if (error) {
    throw new Error(
      translateSupabaseError(
        error,
        'Não foi possível carregar os canais de atendimento do estúdio.',
      ),
    );
  }
  const payload = asObj(data);
  if (payload.ok === false) {
    throw new Error(
      String(
        payload.message ??
          'Não foi possível carregar os canais de atendimento do estúdio.',
      ),
    );
  }
  const rows = Array.isArray(payload.items) ? payload.items : [];
  return rows
    .map((raw) => {
      const row = asObj(raw);
      return {
        id: String(row.id ?? ''),
        fullName: String(row.full_name ?? 'Mariane Quintiliano'),
        role: (row.role === 'owner' ? 'owner' : 'admin') as 'owner' | 'admin',
      };
    })
    .filter((a) => Boolean(a.id));
}

export async function listMyConversations(options: {
  readonly search?: string;
  readonly roleHint?: 'staff' | 'client';
  readonly sessionToken?: string | null;
} = {}): Promise<MyConversationsPayload> {
  const { search = '', roleHint = 'client', sessionToken = null } = options;
  const client = await resolveActiveSupabase();
  const q = search.trim().toLowerCase();

  if (isPreviewEnvironment(client, sessionToken)) {
    const scope = roleHint;
    const mapped: DirectConversationSummary[] = previewConversationsStore
      .flatMap((conv): DirectConversationSummary[] => {
        const visibleMsgs = conv.messages.filter((m) =>
          scope === 'staff' ? !m.deletedForAdmin : !m.deletedForClient,
        );
        if (visibleMsgs.length === 0) return [];
        const last = visibleMsgs[visibleMsgs.length - 1];
        const unread = visibleMsgs.filter((m) =>
          scope === 'staff'
            ? m.senderRole === 'client' && !m.isReadByRecipient
            : m.senderRole === 'admin' && !m.isReadByRecipient,
        ).length;
        const summary: DirectConversationSummary = {
          id: conv.id,
          clientId: conv.clientId,
          adminId: conv.adminId,
          counterpartName:
            scope === 'staff' ? conv.clientName : conv.adminName,
          clientAccountDeleted: conv.clientAccountDeleted,
          clientDeletedAt: conv.clientDeletedAt,
          lastMessagePreview: last?.content.slice(0, 140) ?? null,
          lastMessageAt: last?.createdAt ?? null,
          unreadCount: unread,
        };
        return !q || summary.counterpartName.toLowerCase().includes(q)
          ? [summary]
          : [];
      });

    const preRegs =
      scope === 'staff'
        ? previewPreRegisteredList.filter(
            (p) =>
              !q ||
              `${p.firstName} ${p.phone ?? ''} ${p.contactChannel}`
                .toLowerCase()
                .includes(q),
          )
        : [];

    return {
      scope,
      items: mapped,
      total: mapped.length,
      unreadCount: mapped.reduce((acc, item) => acc + item.unreadCount, 0),
      preRegisteredClients: preRegs,
    };
  }

  if (client && (await hasSupabaseUserSession(client))) {
    const { data, error } = await client.rpc('list_my_conversations', {
      p_search: search.trim() || null,
    });
    if (error) {
      throw new Error(
        translateSupabaseError(error, 'Não foi possível carregar as conversas.'),
      );
    }
    const payload = asObj(data);
    if (payload.ok === false) {
      throw new Error(
        String(payload.message ?? 'Não foi possível carregar as conversas.'),
      );
    }
    const scope = payload.scope === 'staff' ? 'staff' : 'client';
    const rawItems = Array.isArray(payload.items) ? payload.items : [];
    const mappedItems: DirectConversationSummary[] = rawItems.map((raw) => {
      const row = asObj(raw);
      return {
        id: String(row.id ?? ''),
        clientId: row.client_id ? String(row.client_id) : null,
        adminId: String(row.admin_id ?? ''),
        counterpartName:
          scope === 'staff'
            ? String(row.client_name ?? 'Cliente')
            : String(row.admin_name ?? 'Administração'),
        clientAccountDeleted: Boolean(row.client_account_deleted),
        clientDeletedAt: row.client_deleted_at
          ? String(row.client_deleted_at)
          : null,
        lastMessagePreview: row.last_message_preview
          ? String(row.last_message_preview)
          : null,
        lastMessageAt: row.last_message_at ? String(row.last_message_at) : null,
        unreadCount: Number(row.unread_count ?? 0) || 0,
      };
    });

    // Filtra conversas cujas mensagens foram totalmente excluídas para este lado
    // e sincroniza a prévia com a última mensagem ainda visível (consistente em todos os dispositivos).
    let items = mappedItems;
    const convIds = mappedItems.map((c) => c.id).filter(Boolean);
    if (convIds.length > 0) {
      const deletedCol =
        scope === 'staff' ? 'deleted_for_admin_at' : 'deleted_for_client_at';
      const { data: visibleRows, error: visibleErr } = await client
        .from('direct_messages')
        .select('conversation_id, content, created_at')
        .in('conversation_id', convIds)
        .is(deletedCol, null)
        .order('created_at', { ascending: false })
        .limit(Math.max(80, convIds.length * 4));

      if (!visibleErr && Array.isArray(visibleRows)) {
        const latestVisible = new Map<
          string,
          { content: string; createdAt: string }
        >();
        for (const row of visibleRows) {
          if (!latestVisible.has(row.conversation_id)) {
            latestVisible.set(row.conversation_id, {
              content: String(row.content ?? '').slice(0, 140),
              createdAt: String(row.created_at ?? ''),
            });
          }
        }
        items = mappedItems
          .filter((item) => latestVisible.has(item.id))
          .map((item) => {
            const latest = latestVisible.get(item.id);
            return latest
              ? {
                  ...item,
                  lastMessagePreview: latest.content,
                  lastMessageAt: latest.createdAt || item.lastMessageAt,
                }
              : item;
          });
      }
    }

    const rawPre = Array.isArray(payload.pre_registered_clients)
      ? payload.pre_registered_clients
      : [];
    const preRegisteredClients: PreRegisteredQuickSendItem[] = rawPre.map(
      (raw) => {
        const row = asObj(raw);
        const apt = row.last_appointment ? asObj(row.last_appointment) : null;
        return {
          id: String(row.id ?? ''),
          preClientCode: row.pre_client_code ? String(row.pre_client_code) : null,
          firstName: String(row.first_name ?? 'Cliente'),
          phone: row.phone ? String(row.phone) : null,
          contactChannel:
            row.contact_channel === 'instagram' ? 'instagram' : 'whatsapp',
          status: String(row.status ?? 'pending'),
          createdAt: String(row.created_at ?? ''),
          lastAppointment:
            apt && apt.id
              ? {
                  id: String(apt.id),
                  serviceName: apt.service_name ? String(apt.service_name) : null,
                  scheduledDate: apt.scheduled_date
                    ? String(apt.scheduled_date)
                    : null,
                  startTime: apt.start_time ? String(apt.start_time) : null,
                  status: apt.status ? String(apt.status) : null,
                }
              : null,
        };
      },
    );

    return {
      scope,
      items,
      total: items.length,
      unreadCount: items.reduce((acc, item) => acc + item.unreadCount, 0),
      preRegisteredClients,
    };
  }

  // Fallback para sessão 2FA administrativa sem JWT Supabase Auth
  if (roleHint === 'staff') {
    const headers = await buildAuthenticatedHeaders(sessionToken, false);
    const params = new URLSearchParams({ resource: 'direct-conversations' });
    if (search.trim()) params.set('search', search.trim());
    const res = await fetch(`/api/admin/services?${params.toString()}`, {
      method: 'GET',
      credentials: 'same-origin',
      headers,
    });
    const body = await readApiJsonSafe<{
      ok?: boolean;
      items?: DirectConversationSummary[];
      unreadCount?: number;
      preRegisteredClients?: PreRegisteredQuickSendItem[];
      error?: unknown;
    }>(res);
    if (!res.ok || !body?.ok) {
      throw new Error(
        extractApiErrorMessage(body, 'Não foi possível carregar as conversas.'),
      );
    }
    return {
      scope: 'staff',
      items: body.items ?? [],
      total: (body.items ?? []).length,
      unreadCount: Number(body.unreadCount ?? 0) || 0,
      preRegisteredClients: body.preRegisteredClients ?? [],
    };
  }

  return {
    scope: 'client',
    items: [],
    total: 0,
    unreadCount: 0,
    preRegisteredClients: [],
  };
}

export async function getConversationMessages(
  conversationId: string,
  options: {
    readonly roleHint?: 'staff' | 'client';
    readonly sessionToken?: string | null;
  } = {},
): Promise<ConversationMessagesPayload> {
  const { roleHint = 'client', sessionToken = null } = options;
  const client = await resolveActiveSupabase();

  if (isPreviewEnvironment(client, sessionToken)) {
    const conv = previewConversationsStore.find((c) => c.id === conversationId);
    if (!conv) {
      throw new Error('Conversa não encontrada.');
    }
    const nowIso = new Date().toISOString();
    conv.messages = conv.messages.map((m) => {
      const isForMe =
        roleHint === 'staff'
          ? m.senderRole === 'client'
          : m.senderRole === 'admin';
      if (isForMe && !m.isReadByRecipient) {
        return { ...m, isReadByRecipient: true, readAt: nowIso };
      }
      return m;
    });
    emitDirectMessagesUpdated();
    const visible = conv.messages.filter((m) =>
      roleHint === 'staff' ? !m.deletedForAdmin : !m.deletedForClient,
    );
    return {
      conversationId: conv.id,
      adminId: conv.adminId,
      clientId: conv.clientId,
      counterpartName:
        roleHint === 'staff' ? conv.clientName : conv.adminName,
      clientAccountDeleted: conv.clientAccountDeleted,
      scope: roleHint,
      items: visible,
      total: visible.length,
    };
  }

  if (client && (await hasSupabaseUserSession(client))) {
    const { data, error } = await client.rpc('get_conversation_messages', {
      p_conversation_id: conversationId,
    });
    if (error) {
      throw new Error(
        translateSupabaseError(error, 'Não foi possível abrir a conversa.'),
      );
    }
    const payload = asObj(data);
    if (payload.ok === false) {
      throw new Error(
        String(payload.message ?? 'Não foi possível abrir a conversa.'),
      );
    }
    const scope = payload.scope === 'staff' ? 'staff' : 'client';
    const rawItems = Array.isArray(payload.items) ? payload.items : [];
    const items: DirectMessageItem[] = rawItems.map((raw) => {
      const row = asObj(raw);
      return {
        id: String(row.id ?? ''),
        senderId: row.sender_id ? String(row.sender_id) : null,
        senderRole: row.sender_role === 'admin' ? 'admin' : 'client',
        content: String(row.content ?? ''),
        isReadByRecipient: Boolean(row.is_read_by_recipient),
        readAt: row.read_at ? String(row.read_at) : null,
        createdAt: String(row.created_at ?? ''),
      };
    });
    emitDirectMessagesUpdated();
    return {
      conversationId: String(payload.conversation_id ?? conversationId),
      adminId: String(payload.admin_id ?? ''),
      clientId: payload.client_id ? String(payload.client_id) : null,
      counterpartName: String(payload.client_name ?? 'Conversa'),
      clientAccountDeleted: Boolean(payload.client_account_deleted),
      scope,
      items,
      total: items.length,
    };
  }

  if (roleHint === 'staff') {
    const headers = await buildAuthenticatedHeaders(sessionToken, false);
    const params = new URLSearchParams({
      resource: 'direct-messages',
      conversationId,
    });
    const res = await fetch(`/api/admin/services?${params.toString()}`, {
      method: 'GET',
      credentials: 'same-origin',
      headers,
    });
    const body = await readApiJsonSafe<Record<string, unknown>>(res);
    if (!res.ok || !body?.ok) {
      throw new Error(
        extractApiErrorMessage(body, 'Não foi possível carregar as mensagens.'),
      );
    }
    emitDirectMessagesUpdated();
    return body as unknown as ConversationMessagesPayload;
  }

  throw new Error('Sessão expirada. Faça login novamente.');
}

export async function sendDirectMessage(
  input: {
    readonly content: string;
    readonly targetClientId?: string | null;
    readonly targetAdminId?: string | null;
    readonly senderRoleHint?: 'admin' | 'client';
  },
  sessionToken?: string | null,
): Promise<SendDirectMessageResult> {
  const check = validateDirectMessageContent(input.content);
  if (!check.valid) {
    throw new Error(check.reason ?? 'Mensagem inválida.');
  }

  const client = await resolveActiveSupabase();

  if (isPreviewEnvironment(client, sessionToken)) {
    const nowIso = new Date().toISOString();
    const senderRole = input.senderRoleHint ?? (input.targetClientId ? 'admin' : 'client');
    let conv: PreviewConversationStoreItem | undefined;

    if (senderRole === 'admin' && input.targetClientId) {
      conv = previewConversationsStore.find(
        (c) => c.clientId === input.targetClientId && !c.clientAccountDeleted,
      );
      if (!conv) {
        const target = PREVIEW_SELECTABLE_CLIENTS.find(
          (c) => c.id === input.targetClientId,
        );
        conv = {
          id: `preview-conv-${Date.now().toString(36)}`,
          clientId: input.targetClientId,
          adminId: PREVIEW_ADMINS[0].id,
          clientName: target?.fullName ?? 'Cliente',
          adminName: PREVIEW_ADMINS[0].fullName,
          clientAccountDeleted: false,
          clientDeletedAt: null,
          messages: [],
        };
        previewConversationsStore = [conv, ...previewConversationsStore];
      }
    } else {
      const targetAdminId = input.targetAdminId || PREVIEW_ADMINS[0].id;
      const targetAdmin =
        PREVIEW_ADMINS.find((a) => a.id === targetAdminId) ?? PREVIEW_ADMINS[0];
      conv = previewConversationsStore.find(
        (c) => c.adminId === targetAdmin.id && !c.clientAccountDeleted,
      );
      if (!conv) {
        conv = {
          id: `preview-conv-${Date.now().toString(36)}`,
          clientId: 'preview-client-01',
          adminId: targetAdmin.id,
          clientName: 'Ana Clara Ferreira',
          adminName: targetAdmin.fullName,
          clientAccountDeleted: false,
          clientDeletedAt: null,
          messages: [],
        };
        previewConversationsStore = [conv, ...previewConversationsStore];
      }
    }

    if (conv.clientAccountDeleted) {
      throw new Error(
        'Este cliente excluiu a conta — não é mais possível enviar mensagens.',
      );
    }

    const msgId = `preview-dm-${Date.now().toString(36)}`;
    conv.messages.push({
      id: msgId,
      senderId: senderRole === 'admin' ? conv.adminId : conv.clientId,
      senderRole,
      content: check.normalized,
      isReadByRecipient: false,
      readAt: null,
      createdAt: nowIso,
    });
    emitDirectMessagesUpdated();
    return {
      ok: true,
      conversationId: conv.id,
      messageId: msgId,
      notificationId: null,
      senderRole,
      content: check.normalized,
      createdAt: nowIso,
    };
  }

  if (client && (await hasSupabaseUserSession(client))) {
    const { data, error } = await client.rpc('send_direct_message', {
      p_content: check.normalized,
      p_target_client_id: input.targetClientId ?? null,
      p_target_admin_id: input.targetAdminId ?? null,
    });

    if (error) {
      throw new Error(
        translateSupabaseError(error, 'Não foi possível enviar a mensagem.'),
      );
    }

    const payload = asObj(data);
    if (payload.ok === false) {
      throw new Error(
        String(payload.message ?? 'Não foi possível enviar a mensagem.'),
      );
    }

    const pushPayload = asObj(payload.push);
    const recipientRole =
      payload.recipient_role === 'admin' ? 'admin' : 'client';
    const recipientUserId =
      typeof pushPayload.recipient_user_id === 'string'
        ? pushPayload.recipient_user_id
        : typeof payload.recipient_user_id === 'string'
          ? payload.recipient_user_id
          : null;

    if (recipientRole === 'admin') {
      void triggerBotWorkerSilently();
    } else if (recipientUserId) {
      void triggerGmailPushBotEvent({
        botFlow: 'direct_message',
        targetScope: 'client_user',
        targetUserId: recipientUserId,
        pushCategory: 'messages',
        title: String(pushPayload.title ?? 'Nova mensagem no portal'),
        body: String(pushPayload.body ?? check.normalized.slice(0, 140)),
        actionUrl: String(
          pushPayload.url ??
            `/mensagens?conversa=${String(payload.conversation_id ?? '')}`,
        ),
        templatePayload: {
          senderName: 'Estúdio Mariane Quintiliano',
          preview: check.normalized.slice(0, 240),
        },
        relatedEntityId: String(payload.message_id ?? payload.conversation_id ?? ''),
        sessionToken,
      });
    }

    emitDirectMessagesUpdated();

    return {
      ok: true,
      conversationId: String(payload.conversation_id ?? ''),
      messageId: String(payload.message_id ?? ''),
      notificationId: payload.notification_id
        ? String(payload.notification_id)
        : null,
      senderRole: payload.sender_role === 'admin' ? 'admin' : 'client',
      content: String(payload.content ?? check.normalized),
      createdAt: String(payload.created_at ?? new Date().toISOString()),
    };
  }

  // Fallback autenticado para sessões 2FA administrativas sem JWT Supabase Auth
  if (input.targetClientId) {
    const headers = await buildAuthenticatedHeaders(sessionToken, true);
    const res = await fetch('/api/admin/services', {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify({
        action: 'send-client-portal-message',
        clientId: input.targetClientId,
        kind: 'general_thank_you',
        title: 'Nova mensagem do estúdio',
        message: check.normalized,
        serviceName: 'Mensagem Direta',
      }),
    });
    const body = await readApiJsonSafe<{
      ok?: boolean;
      id?: string;
      conversationId?: string | null;
      messageId?: string | null;
      createdAt?: string;
      error?: unknown;
    }>(res);
    if (!res.ok || !body?.ok) {
      throw new Error(
        extractApiErrorMessage(body, 'Não foi possível enviar a mensagem.'),
      );
    }

    void triggerGmailPushBotEvent({
      botFlow: 'direct_message',
      targetScope: 'client_user',
      targetUserId: input.targetClientId,
      pushCategory: 'messages',
      title: 'Nova mensagem do estúdio',
      body: check.normalized.slice(0, 140),
      actionUrl: body.conversationId
        ? `/mensagens?conversa=${body.conversationId}`
        : '/mensagens',
      templatePayload: {
        senderName: 'Estúdio Mariane Quintiliano',
        preview: check.normalized.slice(0, 240),
      },
      relatedEntityId: body.messageId ?? body.id ?? null,
      sessionToken,
    });

    emitDirectMessagesUpdated();

    return {
      ok: true,
      conversationId: body.conversationId ?? '',
      messageId: body.messageId ?? body.id ?? `dm-${Date.now()}`,
      notificationId: body.id ?? null,
      senderRole: 'admin',
      content: check.normalized,
      createdAt: body.createdAt ?? new Date().toISOString(),
    };
  }

  throw new Error('Sessão expirada. Faça login novamente para enviar mensagens.');
}

export async function deleteMessageForMe(
  messageId: string,
  options: {
    readonly roleHint?: 'staff' | 'client';
    readonly sessionToken?: string | null;
  } = {},
): Promise<void> {
  const { roleHint = 'client', sessionToken = null } = options;
  const client = await resolveActiveSupabase();

  if (isPreviewEnvironment(client, sessionToken)) {
    for (const conv of previewConversationsStore) {
      for (const msg of conv.messages) {
        if (msg.id === messageId) {
          if (roleHint === 'staff') msg.deletedForAdmin = true;
          else msg.deletedForClient = true;
        }
      }
    }
    emitDirectMessagesUpdated();
    return;
  }

  if (client && (await hasSupabaseUserSession(client))) {
    const { data, error } = await client.rpc('delete_message_for_me', {
      p_message_id: messageId,
    });
    const payload = asObj(data);
    if (!error && payload.ok !== false) {
      emitDirectMessagesUpdated();
      return;
    }
    // Se a RPC recusar (ex.: mensagem recebida do outro lado), usa o endpoint autenticado
    // correspondente para ocultar unilateralmente sem apagar para a outra parte.
    if (roleHint === 'client') {
      const { data: sessionData } = await client.auth.getSession();
      const accessToken = sessionData.session?.access_token;
      if (accessToken) {
        const res = await fetch('/api/client/direct-messages', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({
            operation: 'delete-message-for-me',
            messageId,
          }),
        });
        const body = await readApiJsonSafe<{ ok?: boolean; error?: unknown }>(res);
        if (res.ok && body?.ok) {
          emitDirectMessagesUpdated();
          return;
        }
        throw new Error(
          extractApiErrorMessage(body, 'Não foi possível excluir a mensagem.'),
        );
      }
    } else if (roleHint === 'staff') {
      const headers = await buildAuthenticatedHeaders(sessionToken, true);
      const res = await fetch('/api/admin/services', {
        method: 'POST',
        credentials: 'same-origin',
        headers,
        body: JSON.stringify({
          action: 'delete-direct-message-for-me',
          messageId,
        }),
      });
      const body = await readApiJsonSafe<{ ok?: boolean; error?: unknown }>(res);
      if (res.ok && body?.ok) {
        emitDirectMessagesUpdated();
        return;
      }
      throw new Error(
        extractApiErrorMessage(body, 'Não foi possível excluir a mensagem.'),
      );
    }

    if (error) {
      throw new Error(
        translateSupabaseError(error, 'Não foi possível excluir a mensagem.'),
      );
    }
    throw new Error(
      String(payload.message ?? 'Não foi possível excluir a mensagem.'),
    );
  }

  if (roleHint === 'staff') {
    const headers = await buildAuthenticatedHeaders(sessionToken, true);
    const res = await fetch('/api/admin/services', {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify({
        action: 'delete-direct-message-for-me',
        messageId,
      }),
    });
    const body = await readApiJsonSafe<{ ok?: boolean; error?: unknown }>(res);
    if (!res.ok || !body?.ok) {
      throw new Error(
        extractApiErrorMessage(body, 'Não foi possível excluir a mensagem.'),
      );
    }
    emitDirectMessagesUpdated();
  }
}

export async function deleteConversationForMe(
  conversationId: string,
  options: {
    readonly roleHint?: 'staff' | 'client';
    readonly sessionToken?: string | null;
  } = {},
): Promise<void> {
  const { roleHint = 'client', sessionToken = null } = options;
  const client = await resolveActiveSupabase();

  if (isPreviewEnvironment(client, sessionToken)) {
    const conv = previewConversationsStore.find((c) => c.id === conversationId);
    if (conv) {
      for (const msg of conv.messages) {
        if (roleHint === 'staff') msg.deletedForAdmin = true;
        else msg.deletedForClient = true;
      }
    }
    emitDirectMessagesUpdated();
    return;
  }

  if (roleHint === 'staff') {
    const headers = await buildAuthenticatedHeaders(sessionToken, true);
    const res = await fetch('/api/admin/services', {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify({
        action: 'delete-direct-conversation-for-me',
        conversationId,
      }),
    });
    const body = await readApiJsonSafe<{ ok?: boolean; error?: unknown }>(res);
    if (!res.ok || !body?.ok) {
      throw new Error(
        extractApiErrorMessage(body, 'Não foi possível excluir a conversa.'),
      );
    }
    emitDirectMessagesUpdated();
    return;
  }

  if (client && (await hasSupabaseUserSession(client))) {
    const { data: sessionData } = await client.auth.getSession();
    const accessToken = sessionData.session?.access_token;
    if (!accessToken) {
      throw new Error('Sessão expirada. Faça login novamente.');
    }
    const res = await fetch('/api/client/direct-messages', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        operation: 'delete-conversation-for-me',
        conversationId,
      }),
    });
    const body = await readApiJsonSafe<{ ok?: boolean; error?: unknown }>(res);
    if (!res.ok || !body?.ok) {
      throw new Error(
        extractApiErrorMessage(body, 'Não foi possível excluir a conversa.'),
      );
    }
    emitDirectMessagesUpdated();
    return;
  }

  throw new Error('Sessão expirada. Faça login novamente.');
}

export async function generatePreRegistrationLink(
  preRegisteredClientId: string,
  sessionToken?: string | null,
): Promise<{
  readonly url: string;
  readonly expiresAt: string;
  readonly preClientCode?: string | null;
}> {
  const client = await resolveActiveSupabase();
  if (isPreviewEnvironment(client, sessionToken)) {
    const origin =
      typeof window !== 'undefined' ? window.location.origin : 'https://mqdesigner.app';
    const previewMatch = previewPreRegisteredList.find(
      (item) => item.id === preRegisteredClientId,
    );
    return {
      url: `${origin}/concluir-cadastro?token=preview-${encodeURIComponent(preRegisteredClientId)}`,
      expiresAt: new Date(Date.now() + 72 * 3600_000).toISOString(),
      preClientCode: previewMatch?.preClientCode ?? 'PRE-1001',
    };
  }

  const headers = await buildAuthenticatedHeaders(sessionToken, true);
  const res = await fetch('/api/pre-registration/create-token', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({
      preClientId: preRegisteredClientId,
      preRegisteredClientId,
    }),
  });
  const body = await readApiJsonSafe<{
    ok?: boolean;
    success?: boolean;
    link?: string;
    registrationLink?: string;
    registrationUrl?: string;
    url?: string;
    expiresAt?: string;
    preClientCode?: string | null;
    pre_client_code?: string | null;
    error?: unknown;
  }>(res);
  if (!res.ok || (!body?.ok && !body?.success)) {
    throw new Error(
      extractApiErrorMessage(
        body,
        'Não foi possível gerar o link exclusivo de cadastro.',
      ),
    );
  }
  const url =
    body.link ?? body.registrationLink ?? body.registrationUrl ?? body.url ?? '';
  if (!url) {
    throw new Error('Link de cadastro não retornado pelo servidor.');
  }
  return {
    url,
    expiresAt: body.expiresAt ?? new Date(Date.now() + 72 * 3600_000).toISOString(),
    preClientCode: body.preClientCode ?? body.pre_client_code ?? null,
  };
}
