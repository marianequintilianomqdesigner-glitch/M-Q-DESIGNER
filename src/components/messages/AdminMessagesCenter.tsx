import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import {
  ArrowLeft,
  CheckCheck,
  Copy,
  Instagram,
  Loader2,
  Lock,
  MessageCircle,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  Send,
  Trash2,
  UserCheck,
  UserPlus,
  X,
} from 'lucide-react';
import { useAdaptiveDeviceShell } from '../../hooks/useAdaptiveDeviceShell';
import { getSupabaseClient } from '../../lib/supabase';
import {
  deleteConversationForMe,
  deleteMessageForMe,
  generatePreRegistrationLink,
  getConversationMessages,
  listMyConversations,
  listSelectableClients,
  sendDirectMessage,
  subscribeDirectMessagesUpdated,
  type ConversationMessagesPayload,
  type DirectConversationSummary,
  type DirectMessageItem,
  type PreRegisteredQuickSendItem,
  type SelectableClientItem,
} from '../../services/directMessagesService';
import { useDirectTypingIndicator } from '../../services/directMessagesTyping';
import {
  buildPreRegistrationInviteMessage,
  buildPreRegistrationWhatsappHref,
  copyTextWithGuaranteedFallback,
  DIRECT_MESSAGE_MAX_LENGTH,
  formatMessageBubbleTime,
  hasAtLeastOneLetter,
  resolveInstagramDirectInboxUrl,
} from '../../utils/messaging';
import {
  findActiveTypingForChat,
  formatTypingBubbleText,
  formatTypingShortLabel,
} from '../../utils/typingIndicator';
import { formatDateBR, formatTimeShort } from '../../utils/scheduling';
import { toast } from '../../utils/toastBus';
import { openExternalMessengerLink } from '../../utils/whatsapp';
import { getSmartCacheEntry, setSmartCache } from '../../store/smartDataCache';
import { MessagesSkeleton } from '../ui/ScreenSkeleton';

const ADMIN_MESSAGES_CACHE_KEY = 'admin:messages:list';
interface CachedAdminMessages {
  readonly items: DirectConversationSummary[];
  readonly preRegisteredClients: PreRegisteredQuickSendItem[];
}

interface AdminMessagesCenterProps {
  readonly sessionToken?: string | null;
  readonly adminId?: string | null;
  readonly adminName?: string | null;
  readonly initialConversationId?: string | null;
  readonly initialClientId?: string | null;
}

type LeftTab = 'registered' | 'preregistered';

export function AdminMessagesCenter({
  sessionToken = null,
  adminId = null,
  adminName = null,
  initialConversationId = null,
  initialClientId = null,
}: AdminMessagesCenterProps) {
  const { shellMode } = useAdaptiveDeviceShell();
  const isDesktop = shellMode === 'desktop';

  const initialCachedMessages = useMemo(
    () => getSmartCacheEntry<CachedAdminMessages>(ADMIN_MESSAGES_CACHE_KEY),
    [],
  );
  const [leftTab, setLeftTab] = useState<LeftTab>('registered');
  const [searchQuery, setSearchQuery] = useState('');
  const [conversations, setConversations] = useState<DirectConversationSummary[]>(
    () => initialCachedMessages?.data.items ?? [],
  );
  const [preRegistered, setPreRegistered] = useState<PreRegisteredQuickSendItem[]>(
    () => initialCachedMessages?.data.preRegisteredClients ?? [],
  );
  const [loadingList, setLoadingList] = useState(() => !initialCachedMessages);
  const [refreshingList, setRefreshingList] = useState(false);

  // Conversa ativa ou rascunho de nova conversa para cliente cadastrada
  const [activeConversationId, setActiveConversationId] = useState<string | null>(
    initialConversationId,
  );
  const [pendingTargetClient, setPendingTargetClient] =
    useState<SelectableClientItem | null>(null);
  const [thread, setThread] = useState<ConversationMessagesPayload | null>(null);
  const [loadingThread, setLoadingThread] = useState(false);

  // Compositor somente texto
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [deletingMessageId, setDeletingMessageId] = useState<string | null>(null);
  const [deleteConvTarget, setDeleteConvTarget] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [deletingConversation, setDeletingConversation] = useState(false);

  const { typingMap, notifyTyping, stopTyping } = useDirectTypingIndicator({
    viewerRole: 'admin',
    senderName: (adminName ?? '').trim() || 'Administração',
  });

  // Modal "Nova Conversa" (somente clientes cadastradas ativas via admin_list_selectable_clients)
  const [newChatOpen, setNewChatOpen] = useState(false);
  const [newChatSearch, setNewChatSearch] = useState('');
  const [selectableClients, setSelectableClients] = useState<SelectableClientItem[]>([]);
  const [loadingSelectable, setLoadingSelectable] = useState(false);

  // Estado de envio individual de pré-cadastrados
  const [busyPreId, setBusyPreId] = useState<string | null>(null);
  const [cachedPreLinks, setCachedPreLinks] = useState<Record<string, string>>({});

  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadConversations = useCallback(
    async (silent = false) => {
      if (silent) setRefreshingList(true);
      else setLoadingList(true);
      try {
        const res = await listMyConversations({
          roleHint: 'staff',
          sessionToken,
        });
        setConversations(res.items);
        setPreRegistered(res.preRegisteredClients);
        setSmartCache<CachedAdminMessages>(
          ADMIN_MESSAGES_CACHE_KEY,
          {
            items: res.items,
            preRegisteredClients: res.preRegisteredClients,
          },
          {
            realtimeTables: [
              'direct_messages',
              'direct_conversations',
              'pre_registered_clients',
            ],
          },
        );
      } catch (err) {
        toast.error(
          err instanceof Error
            ? err.message
            : 'Não foi possível carregar a central de mensagens.',
        );
      } finally {
        setLoadingList(false);
        setRefreshingList(false);
      }
    },
    [sessionToken],
  );

  const loadThread = useCallback(
    async (conversationId: string, silent = false) => {
      if (!silent) setLoadingThread(true);
      try {
        const res = await getConversationMessages(conversationId, {
          roleHint: 'staff',
          sessionToken,
        });
        setThread(res);
        setConversations((prev) =>
          prev.map((c) =>
            c.id === conversationId ? { ...c, unreadCount: 0 } : c,
          ),
        );
      } catch (err) {
        if (!silent) {
          toast.error(
            err instanceof Error
              ? err.message
              : 'Não foi possível carregar as mensagens desta conversa.',
          );
        }
      } finally {
        if (!silent) setLoadingThread(false);
      }
    },
    [sessionToken],
  );

  useEffect(() => {
    const cached = getSmartCacheEntry<CachedAdminMessages>(ADMIN_MESSAGES_CACHE_KEY);
    if (cached && !cached.stale) {
      setLoadingList(false);
      return;
    }
    void loadConversations(Boolean(cached));
  }, [loadConversations]);

  // Abre automaticamente conversa específica vinda de URL (?conversa=...) ou CRM
  useEffect(() => {
    if (initialConversationId) {
      setLeftTab('registered');
      setPendingTargetClient(null);
      setActiveConversationId(initialConversationId);
    }
  }, [initialConversationId]);

  useEffect(() => {
    if (!initialClientId) return;
    const existing = conversations.find((c) => c.clientId === initialClientId);
    if (existing) {
      setLeftTab('registered');
      setPendingTargetClient(null);
      setActiveConversationId(existing.id);
      return;
    }
    void listSelectableClients('', sessionToken)
      .then((clients) => {
        const match = clients.find((c) => c.id === initialClientId);
        if (match) {
          setLeftTab('registered');
          setActiveConversationId(null);
          setPendingTargetClient(match);
        }
      })
      .catch(() => undefined);
  }, [initialClientId, conversations, sessionToken]);

  useEffect(() => {
    if (activeConversationId) {
      void loadThread(activeConversationId, false);
    } else {
      setThread(null);
    }
  }, [activeConversationId, loadThread]);

  // Scroll suave ao final da conversa quando novas mensagens chegam
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [thread?.items.length]);

  // Realtime Supabase (debounce 300ms) + barramento interno
  useEffect(() => {
    const scheduleRefresh = () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      debounceRef.current = setTimeout(() => {
        void loadConversations(true);
        if (activeConversationId) {
          void loadThread(activeConversationId, true);
        }
      }, 300);
    };

    const unsubLocal = subscribeDirectMessagesUpdated(scheduleRefresh);
    const client = getSupabaseClient();
    let channel: ReturnType<NonNullable<typeof client>['channel']> | null = null;
    if (client) {
      try {
        const topic = `mq-admin-direct-messages-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        channel = client
          .channel(topic)
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'direct_messages' },
            scheduleRefresh,
          )
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'direct_conversations' },
            scheduleRefresh,
          )
          .subscribe();
      } catch (realtimeErr) {
        console.warn(
          '[AdminMessagesCenter] Falha não bloqueante no Realtime:',
          realtimeErr,
        );
        channel = null;
      }
    }

    return () => {
      unsubLocal();
      if (debounceRef.current) clearTimeout(debounceRef.current);
      if (client && channel) {
        try {
          void client.removeChannel(channel);
        } catch {
          // ignora falha de limpeza
        }
      }
    };
  }, [loadConversations, loadThread, activeConversationId]);

  const openNewChatPicker = useCallback(async () => {
    setNewChatOpen(true);
    setNewChatSearch('');
    setLoadingSelectable(true);
    try {
      const items = await listSelectableClients('', sessionToken);
      setSelectableClients(items);
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : 'Não foi possível buscar clientes cadastradas.',
      );
    } finally {
      setLoadingSelectable(false);
    }
  }, [sessionToken]);

  const filteredSelectableClients = useMemo(() => {
    const q = newChatSearch.trim().toLowerCase();
    if (!q) return selectableClients;
    return selectableClients.filter((c) =>
      `${c.fullName} ${c.phone} ${c.email} ${c.cpf}`.toLowerCase().includes(q),
    );
  }, [selectableClients, newChatSearch]);

  const filteredConversations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return conversations;
    return conversations.filter((c) =>
      `${c.counterpartName} ${c.lastMessagePreview ?? ''}`
        .toLowerCase()
        .includes(q),
    );
  }, [conversations, searchQuery]);

  const filteredPreRegistered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return preRegistered;
    return preRegistered.filter((p) =>
      `${p.firstName} ${p.phone ?? ''} ${p.contactChannel} ${p.lastAppointment?.serviceName ?? ''}`
        .toLowerCase()
        .includes(q),
    );
  }, [preRegistered, searchQuery]);

  const totalUnreadRegistered = useMemo(
    () => conversations.reduce((acc, item) => acc + item.unreadCount, 0),
    [conversations],
  );

  const activeConversationMeta = useMemo(
    () => conversations.find((c) => c.id === activeConversationId) ?? null,
    [conversations, activeConversationId],
  );

  const isDeletedAccountChat = Boolean(
    thread?.clientAccountDeleted ?? activeConversationMeta?.clientAccountDeleted,
  );
  const canSendText = hasAtLeastOneLetter(draft) && !sending && !isDeletedAccountChat;

  const activeTypingTarget = useMemo(
    () => ({
      conversationId: activeConversationId,
      clientId:
        thread?.clientId ??
        activeConversationMeta?.clientId ??
        pendingTargetClient?.id ??
        null,
      adminId: thread?.adminId || activeConversationMeta?.adminId || adminId || null,
    }),
    [
      activeConversationId,
      thread?.clientId,
      thread?.adminId,
      activeConversationMeta?.clientId,
      activeConversationMeta?.adminId,
      pendingTargetClient?.id,
      adminId,
    ],
  );

  const activeRemoteTyping = useMemo(
    () =>
      findActiveTypingForChat(typingMap, {
        conversationId: activeConversationId,
        clientId: activeTypingTarget.clientId,
        adminId: activeTypingTarget.adminId,
        expectedSenderRole: 'client',
      }),
    [
      typingMap,
      activeConversationId,
      activeTypingTarget.clientId,
      activeTypingTarget.adminId,
    ],
  );

  useEffect(() => {
    if (activeRemoteTyping) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [activeRemoteTyping]);

  useEffect(() => {
    stopTyping();
  }, [activeConversationId, pendingTargetClient?.id, stopTyping]);

  const handleSelectNewClient = (client: SelectableClientItem) => {
    setNewChatOpen(false);
    setLeftTab('registered');
    const existing = conversations.find(
      (c) => c.clientId === client.id && !c.clientAccountDeleted,
    );
    if (existing) {
      setPendingTargetClient(null);
      setActiveConversationId(existing.id);
    } else {
      setActiveConversationId(null);
      setThread(null);
      setPendingTargetClient(client);
    }
  };

  const handleSend = async () => {
    if (!canSendText) return;
    const targetClientId =
      thread?.clientId ??
      activeConversationMeta?.clientId ??
      pendingTargetClient?.id ??
      null;
    if (!targetClientId) {
      toast.error('Selecione uma cliente cadastrada para enviar a mensagem.');
      return;
    }

    const textToSend = draft.trim();
    stopTyping(activeTypingTarget);
    setSending(true);
    try {
      const result = await sendDirectMessage(
        {
          content: textToSend,
          targetClientId,
          senderRoleHint: 'admin',
        },
        sessionToken,
      );
      setDraft('');
      setPendingTargetClient(null);
      const nextConvId = result.conversationId || activeConversationId;
      if (nextConvId) {
        setActiveConversationId(nextConvId);
        // Patch otimista imediato para sensação fluida
        setThread((prev) => {
          const optimisticMsg: DirectMessageItem = {
            id: result.messageId,
            senderId: null,
            senderRole: 'admin',
            content: result.content,
            isReadByRecipient: false,
            readAt: null,
            createdAt: result.createdAt,
          };
          if (!prev || prev.conversationId !== nextConvId) {
            return {
              conversationId: nextConvId,
              adminId: '',
              clientId: targetClientId,
              counterpartName:
                pendingTargetClient?.fullName ??
                activeConversationMeta?.counterpartName ??
                'Cliente',
              clientAccountDeleted: false,
              scope: 'staff',
              items: [optimisticMsg],
              total: 1,
            };
          }
          if (prev.items.some((m) => m.id === result.messageId)) return prev;
          return {
            ...prev,
            items: [...prev.items, optimisticMsg],
            total: prev.total + 1,
          };
        });
      }
      void loadConversations(true);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Não foi possível enviar a mensagem.',
      );
    } finally {
      setSending(false);
    }
  };

  const handleComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      if (canSendText) {
        void handleSend();
      }
    }
  };

  const handleDeleteForMe = async (messageId: string) => {
    setDeletingMessageId(messageId);
    const previous = thread;
    setThread((prev) =>
      prev
        ? {
            ...prev,
            items: prev.items.filter((m) => m.id !== messageId),
            total: Math.max(0, prev.total - 1),
          }
        : prev,
    );
    try {
      await deleteMessageForMe(messageId, {
        roleHint: 'staff',
        sessionToken,
      });
      toast.info('Mensagem removida da sua visualização.');
    } catch (err) {
      setThread(previous);
      toast.error(
        err instanceof Error
          ? err.message
          : 'Não foi possível excluir a mensagem.',
      );
    } finally {
      setDeletingMessageId(null);
    }
  };

  const handleConfirmDeleteConversation = async () => {
    if (!deleteConvTarget || deletingConversation) return;
    const target = deleteConvTarget;
    setDeletingConversation(true);
    try {
      await deleteConversationForMe(target.id, {
        roleHint: 'staff',
        sessionToken,
      });
      setConversations((prev) => prev.filter((c) => c.id !== target.id));
      if (activeConversationId === target.id) {
        stopTyping();
        setActiveConversationId(null);
        setPendingTargetClient(null);
        setThread(null);
        setDraft('');
      }
      setDeleteConvTarget(null);
      toast.info('Conversa excluída por inteiro da sua visualização.');
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : 'Não foi possível excluir a conversa.',
      );
    } finally {
      setDeletingConversation(false);
    }
  };

  const resolveOrGeneratePreLink = async (
    pre: PreRegisteredQuickSendItem,
  ): Promise<{ readonly url: string; readonly preClientCode: string | null }> => {
    const existing = cachedPreLinks[pre.id];
    if (existing) {
      return { url: existing, preClientCode: pre.preClientCode ?? null };
    }
    const generated = await generatePreRegistrationLink(pre.id, sessionToken);
    setCachedPreLinks((prev) => ({ ...prev, [pre.id]: generated.url }));
    return {
      url: generated.url,
      preClientCode: generated.preClientCode ?? pre.preClientCode ?? null,
    };
  };

  const handleSendPreWhatsapp = async (pre: PreRegisteredQuickSendItem) => {
    if (!pre.phone) {
      toast.warning(
        'Esta cliente pré-cadastrada não possui telefone informado. Use o envio pelo Instagram ou copie o link.',
      );
      return;
    }
    setBusyPreId(pre.id);
    try {
      const { url: linkUrl, preClientCode } = await resolveOrGeneratePreLink(pre);
      const message = buildPreRegistrationInviteMessage({
        firstName: pre.firstName,
        linkUrl,
        preClientCode,
        lastAppointment: pre.lastAppointment,
      });
      const href = buildPreRegistrationWhatsappHref(pre.phone, message);
      if (!href) {
        toast.error('Número de WhatsApp inválido para abertura direta.');
        return;
      }
      openExternalMessengerLink(href);
      toast.success(`Abrindo WhatsApp para ${pre.firstName} com link exclusivo.`);
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : 'Não foi possível preparar o envio pelo WhatsApp.',
      );
    } finally {
      setBusyPreId(null);
    }
  };

  const handleSendPreInstagram = async (pre: PreRegisteredQuickSendItem) => {
    setBusyPreId(pre.id);
    try {
      const { url: linkUrl, preClientCode } = await resolveOrGeneratePreLink(pre);
      const message = buildPreRegistrationInviteMessage({
        firstName: pre.firstName,
        linkUrl,
        preClientCode,
        lastAppointment: pre.lastAppointment,
      });
      const copied = await copyTextWithGuaranteedFallback(message);
      openExternalMessengerLink(resolveInstagramDirectInboxUrl());
      if (copied) {
        toast.success(
          `Mensagem e link de ${pre.firstName} copiados! Cole no Instagram Direct.`,
        );
      } else {
        toast.info('Abrindo Instagram Direct. Envie o link exclusivo à cliente.');
      }
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : 'Não foi possível preparar o envio pelo Instagram.',
      );
    } finally {
      setBusyPreId(null);
    }
  };

  const handleCopyPreMessage = async (pre: PreRegisteredQuickSendItem) => {
    setBusyPreId(pre.id);
    try {
      const { url: linkUrl, preClientCode } = await resolveOrGeneratePreLink(pre);
      const message = buildPreRegistrationInviteMessage({
        firstName: pre.firstName,
        linkUrl,
        preClientCode,
        lastAppointment: pre.lastAppointment,
      });
      const copied = await copyTextWithGuaranteedFallback(message);
      if (copied) {
        toast.success(`Mensagem e link exclusivo de ${pre.firstName} copiados!`);
      } else {
        toast.warning('Não foi possível acessar a área de transferência.');
      }
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : 'Não foi possível gerar o link de pré-cadastro.',
      );
    } finally {
      setBusyPreId(null);
    }
  };

  const hasActiveChat = Boolean(activeConversationId || pendingTargetClient);
  const showListPane = isDesktop || !hasActiveChat;
  const showChatPane = isDesktop || hasActiveChat;

  const activeChatName =
    pendingTargetClient?.fullName ??
    thread?.counterpartName ??
    activeConversationMeta?.counterpartName ??
    'Cliente';

  if (loadingList && conversations.length === 0 && preRegistered.length === 0) {
    return <MessagesSkeleton />;
  }

  return (
    <div
      data-testid="admin-messages-center"
      className="flex h-full min-h-0 w-full overflow-hidden bg-mq-black text-mq-white"
    >
      {/* PAINEL ESQUERDO: Abas (Clientes Cadastrados | Pré-cadastrados) + Lista */}
      {showListPane && (
        <aside
          aria-label="Lista de conversas e pré-cadastros"
          className={`flex min-h-0 flex-col overflow-hidden border-mq-border bg-mq-charcoal ${
            isDesktop
              ? 'w-[350px] shrink-0 border-r'
              : 'w-full flex-1'
          }`}
        >
          <header className="flex shrink-0 flex-col gap-2.5 border-b border-mq-border bg-mq-black/70 px-3.5 py-3">
            <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
              <div className="w-full min-w-0 md:w-auto">
                <h1 className="truncate font-display text-base font-semibold text-mq-white lg:text-lg">
                  Central de Mensagens
                </h1>
              </div>
              <div className="flex w-full shrink-0 flex-nowrap items-center gap-1.5 md:w-auto">
                <button
                  type="button"
                  data-testid="admin-messages-new-chat-btn"
                  onClick={() => {
                    void openNewChatPicker();
                  }}
                  className="inline-flex h-9 flex-1 min-w-0 items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-2.5 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 whitespace-nowrap md:flex-none"
                >
                  <Plus size={14} className="shrink-0" aria-hidden="true" />
                  <span className="truncate">Nova</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void loadConversations(true);
                  }}
                  aria-label="Atualizar conversas"
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted transition-colors hover:border-mq-gold/60 hover:text-mq-gold"
                >
                  <RefreshCw
                    size={14}
                    className={refreshingList ? 'animate-spin text-mq-gold' : ''}
                    aria-hidden="true"
                  />
                </button>
              </div>
            </div>

            {/* Abas principais */}
            <div
              role="tablist"
              aria-label="Categorias da central de mensagens"
              className="grid grid-cols-2 gap-1 rounded-lg border border-mq-border bg-mq-charcoal p-1"
            >
              <button
                type="button"
                role="tab"
                aria-selected={leftTab === 'registered'}
                data-testid="admin-messages-tab-registered"
                onClick={() => setLeftTab('registered')}
                className={`flex min-h-[34px] items-center justify-center gap-1.5 rounded-md px-2 text-xs font-semibold transition-colors ${
                  leftTab === 'registered'
                    ? 'bg-mq-gold text-mq-black'
                    : 'text-mq-muted hover:text-mq-white'
                }`}
              >
                <UserCheck size={13} aria-hidden="true" />
                <span>Cadastrados</span>
                {totalUnreadRegistered > 0 && (
                  <span
                    className={`inline-flex min-w-[18px] items-center justify-center rounded-full px-1.5 text-[10px] font-bold ${
                      leftTab === 'registered'
                        ? 'bg-mq-black text-mq-gold'
                        : 'bg-mq-gold text-mq-black'
                    }`}
                  >
                    {totalUnreadRegistered > 99 ? '99+' : totalUnreadRegistered}
                  </span>
                )}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={leftTab === 'preregistered'}
                data-testid="admin-messages-tab-prereg"
                onClick={() => setLeftTab('preregistered')}
                className={`flex min-h-[34px] items-center justify-center gap-1.5 rounded-md px-2 text-xs font-semibold transition-colors ${
                  leftTab === 'preregistered'
                    ? 'bg-mq-gold text-mq-black'
                    : 'text-mq-muted hover:text-mq-white'
                }`}
              >
                <UserPlus size={13} aria-hidden="true" />
                <span>Pré-cadastros</span>
                <span
                  className={`inline-flex min-w-[18px] items-center justify-center rounded-full px-1.5 text-[10px] font-bold ${
                    leftTab === 'preregistered'
                      ? 'bg-mq-black text-mq-gold'
                      : 'bg-mq-black text-mq-muted'
                  }`}
                >
                  {preRegistered.length}
                </span>
              </button>
            </div>

            {/* Busca */}
            <div className="relative">
              <Search
                size={14}
                className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-mq-muted"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={
                  leftTab === 'registered'
                    ? 'Buscar conversa por cliente...'
                    : 'Buscar pré-cadastro por nome ou canal...'
                }
                className="h-9 w-full rounded-lg border border-mq-border bg-mq-charcoal pr-3 pl-9 text-xs text-mq-white placeholder:text-mq-muted/70 focus:border-mq-gold focus:outline-none"
              />
            </div>
          </header>

          {/* Lista com rolagem isolada */}
          <div className="mq-scroll-isolated flex min-h-0 flex-1 flex-col gap-1.5 p-2.5">
            {loadingList ? (
              <div className="flex flex-1 items-center justify-center gap-2 text-xs text-mq-muted">
                <Loader2 size={15} className="animate-spin text-mq-gold" />
                <span>Carregando conversas...</span>
              </div>
            ) : leftTab === 'registered' ? (
              filteredConversations.length === 0 ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-center">
                  <MessageSquare
                    size={22}
                    className="text-mq-gold/70"
                    aria-hidden="true"
                  />
                  <p className="text-xs font-semibold text-mq-white">
                    Nenhuma conversa iniciada ainda
                  </p>
                  <p className="text-[11px] text-mq-muted">
                    Toque em <strong className="text-mq-gold">Nova</strong> para
                    iniciar um atendimento por texto com qualquer cliente cadastrada.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      void openNewChatPicker();
                    }}
                    className="mt-1 inline-flex h-9 items-center gap-1.5 rounded-lg bg-mq-gold px-3.5 text-xs font-semibold text-mq-black"
                  >
                    <Plus size={14} aria-hidden="true" />
                    <span>Iniciar Conversa</span>
                  </button>
                </div>
              ) : (
                filteredConversations.map((conv) => {
                  const selected =
                    activeConversationId === conv.id && !pendingTargetClient;
                  const cardTyping = findActiveTypingForChat(typingMap, {
                    conversationId: conv.id,
                    clientId: conv.clientId,
                    adminId: conv.adminId,
                    expectedSenderRole: 'client',
                  });
                  return (
                    <div
                      key={conv.id}
                      role="group"
                      data-testid={`admin-conversation-item-${conv.id}`}
                      className={`flex w-full shrink-0 items-center gap-1.5 rounded-xl border pr-1.5 transition-colors ${
                        selected
                          ? 'border-mq-gold bg-mq-black'
                          : 'border-mq-border bg-mq-black/55 hover:border-mq-gold/45'
                      }`}
                    >
                      <button
                        type="button"
                        data-testid={`admin-conversation-open-${conv.id}`}
                        onClick={() => {
                          setPendingTargetClient(null);
                          setActiveConversationId(conv.id);
                        }}
                        className="flex min-w-0 flex-1 flex-col gap-1 py-2.5 pr-1 pl-3 text-left"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-xs font-semibold text-mq-white">
                            {conv.counterpartName}
                          </span>
                          <span className="shrink-0 font-mono text-[10px] text-mq-muted tabular-nums">
                            {formatMessageBubbleTime(conv.lastMessageAt)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          {cardTyping ? (
                            <p
                              data-testid={`admin-conversation-typing-${conv.id}`}
                              className="flex min-w-0 items-center gap-1.5 truncate text-[11px] font-medium text-mq-gold"
                            >
                              <span className="inline-flex items-center gap-0.5" aria-hidden="true">
                                <span className="h-1 w-1 animate-bounce rounded-full bg-mq-gold [animation-delay:-0.2s]" />
                                <span className="h-1 w-1 animate-bounce rounded-full bg-mq-gold [animation-delay:-0.1s]" />
                                <span className="h-1 w-1 animate-bounce rounded-full bg-mq-gold" />
                              </span>
                              <span className="truncate">
                                {formatTypingShortLabel('client')}
                              </span>
                            </p>
                          ) : (
                            <p className="truncate text-[11px] text-mq-muted">
                              {conv.clientAccountDeleted
                                ? 'Conta excluída pelo cliente'
                                : conv.lastMessagePreview || 'Sem mensagens'}
                            </p>
                          )}
                          {conv.unreadCount > 0 && (
                            <span className="inline-flex h-5 min-w-[20px] shrink-0 items-center justify-center rounded-full bg-mq-gold px-1.5 text-[10px] font-bold text-mq-black">
                              {conv.unreadCount}
                            </span>
                          )}
                        </div>
                      </button>

                      <button
                        type="button"
                        data-testid={`admin-delete-conversation-${conv.id}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setDeleteConvTarget({
                            id: conv.id,
                            name: conv.counterpartName,
                          });
                        }}
                        title="Excluir conversa por inteiro"
                        aria-label={`Excluir conversa com ${conv.counterpartName}`}
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-mq-muted transition-colors hover:bg-red-950/60 hover:text-red-300"
                      >
                        <Trash2 size={14} aria-hidden="true" />
                      </button>
                    </div>
                  );
                })
              )
            ) : filteredPreRegistered.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-center">
                <UserPlus size={22} className="text-mq-muted" aria-hidden="true" />
                <p className="text-xs font-semibold text-mq-white">
                  Nenhum pré-cadastro pendente
                </p>
                <p className="text-[11px] text-mq-muted">
                  Assim que uma cliente for pré-cadastrada, você poderá enviar o
                  link exclusivo de cadastro por WhatsApp ou Instagram daqui.
                </p>
              </div>
            ) : (
              filteredPreRegistered.map((pre) => {
                const isBusy = busyPreId === pre.id;
                const isWhatsapp = pre.contactChannel === 'whatsapp';
                return (
                  <article
                    key={pre.id}
                    data-testid={`admin-prereg-quick-card-${pre.id}`}
                    className="flex shrink-0 flex-col gap-2 rounded-xl border border-mq-border bg-mq-black p-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <p className="truncate text-xs font-semibold text-mq-white">
                            {pre.firstName}
                          </p>
                          {pre.preClientCode && (
                            <span
                              data-testid={`admin-prereg-code-${pre.id}`}
                              className="shrink-0 rounded border border-mq-gold/40 bg-mq-gold/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-mq-gold"
                            >
                              {pre.preClientCode}
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 truncate font-mono text-[11px] text-mq-muted">
                          {isWhatsapp
                            ? pre.phone || 'Sem telefone'
                            : 'Contato via Instagram Direct'}
                        </p>
                      </div>
                      <span
                        className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-semibold ${
                          isWhatsapp
                            ? 'border-emerald-400/45 bg-emerald-950/35 text-emerald-200'
                            : 'border-mq-gold/45 bg-mq-gold/10 text-mq-gold'
                        }`}
                      >
                        {isWhatsapp ? (
                          <MessageCircle size={11} aria-hidden="true" />
                        ) : (
                          <Instagram size={11} aria-hidden="true" />
                        )}
                        <span>{isWhatsapp ? 'WhatsApp' : 'Instagram'}</span>
                      </span>
                    </div>

                    {pre.lastAppointment?.scheduledDate && (
                      <p className="rounded-lg border border-mq-border/70 bg-mq-charcoal/70 px-2.5 py-1.5 text-[11px] text-mq-muted">
                        Agendado:{' '}
                        <strong className="text-mq-white">
                          {pre.lastAppointment.serviceName || 'Atendimento'}
                        </strong>{' '}
                        · {formatDateBR(pre.lastAppointment.scheduledDate)}
                        {pre.lastAppointment.startTime
                          ? ` às ${formatTimeShort(pre.lastAppointment.startTime)}`
                          : ''}
                      </p>
                    )}

                    <div className="flex flex-wrap items-center gap-1.5">
                      {isWhatsapp && pre.phone ? (
                        <button
                          type="button"
                          data-testid={`prereg-send-whatsapp-${pre.id}`}
                          disabled={isBusy}
                          onClick={() => {
                            void handleSendPreWhatsapp(pre);
                          }}
                          className="inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg bg-emerald-500 px-2.5 text-[11px] font-bold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-50"
                        >
                          {isBusy ? (
                            <Loader2 size={12} className="animate-spin" />
                          ) : (
                            <MessageCircle size={12} aria-hidden="true" />
                          )}
                          <span>WhatsApp + Link</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          data-testid={`prereg-send-instagram-${pre.id}`}
                          disabled={isBusy}
                          onClick={() => {
                            void handleSendPreInstagram(pre);
                          }}
                          className="inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-2.5 text-[11px] font-bold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-50"
                        >
                          {isBusy ? (
                            <Loader2 size={12} className="animate-spin" />
                          ) : (
                            <Instagram size={12} aria-hidden="true" />
                          )}
                          <span>Copiar e abrir Direct</span>
                        </button>
                      )}

                      <button
                        type="button"
                        data-testid={`prereg-copy-link-${pre.id}`}
                        disabled={isBusy}
                        onClick={() => {
                          void handleCopyPreMessage(pre);
                        }}
                        aria-label="Copiar mensagem e link"
                        className="inline-flex h-8 items-center justify-center gap-1 rounded-lg border border-mq-border bg-mq-charcoal px-2.5 text-[11px] font-semibold text-mq-white transition-colors hover:border-mq-gold/60 hover:text-mq-gold disabled:opacity-50"
                      >
                        <Copy size={12} aria-hidden="true" />
                        <span>Copiar</span>
                      </button>
                    </div>
                  </article>
                );
              })
            )}
          </div>
        </aside>
      )}

      {/* PAINEL DIREITO: Chat Somente Texto */}
      {showChatPane && (
        <section
          aria-label="Área da conversa"
          className="flex min-h-0 flex-1 flex-col overflow-hidden bg-mq-black"
        >
          {!hasActiveChat ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
              <span className="flex h-12 w-12 items-center justify-center rounded-2xl border border-mq-gold/45 bg-mq-charcoal text-mq-gold">
                <MessageSquare size={22} aria-hidden="true" />
              </span>
              <div className="max-w-sm space-y-1">
                <h2 className="font-display text-lg font-semibold text-mq-white">
                  Selecione uma conversa
                </h2>
                <p className="text-xs leading-relaxed text-mq-muted">
                  Converse por mensagem de texto diretamente com clientes
                  cadastradas ou envie links de conclusão para pré-cadastros.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  void openNewChatPicker();
                }}
                className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black hover:opacity-90"
              >
                <Plus size={14} aria-hidden="true" />
                <span>Nova Conversa</span>
              </button>
            </div>
          ) : (
            <>
              {/* Cabeçalho da Conversa */}
              <header className="flex shrink-0 items-center justify-between gap-3 border-b border-mq-border bg-mq-charcoal px-3.5 py-2.5">
                <div className="flex min-w-0 items-center gap-2.5">
                  {!isDesktop && (
                    <button
                      type="button"
                      data-testid="admin-messages-mobile-back"
                      onClick={() => {
                        setActiveConversationId(null);
                        setPendingTargetClient(null);
                      }}
                      aria-label="Voltar para a lista"
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-white hover:border-mq-gold/60 hover:text-mq-gold"
                    >
                      <ArrowLeft size={16} aria-hidden="true" />
                    </button>
                  )}
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h2 className="truncate text-sm font-semibold text-mq-white">
                        {activeChatName}
                      </h2>
                      {isDeletedAccountChat && (
                        <span className="shrink-0 rounded border border-amber-400/50 bg-amber-950/40 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200">
                          Conta excluída
                        </span>
                      )}
                    </div>
                    {activeRemoteTyping ? (
                      <p
                        data-testid="admin-chat-header-typing"
                        className="flex items-center gap-1.5 truncate text-[11px] font-medium text-mq-gold"
                      >
                        <span className="inline-flex items-center gap-0.5" aria-hidden="true">
                          <span className="h-1 w-1 animate-bounce rounded-full bg-mq-gold [animation-delay:-0.2s]" />
                          <span className="h-1 w-1 animate-bounce rounded-full bg-mq-gold [animation-delay:-0.1s]" />
                          <span className="h-1 w-1 animate-bounce rounded-full bg-mq-gold" />
                        </span>
                        <span>
                          {formatTypingBubbleText('client', activeRemoteTyping.senderName || activeChatName)}
                        </span>
                      </p>
                    ) : (
                      <p className="truncate text-[11px] text-mq-muted">
                        {isDeletedAccountChat
                          ? 'Histórico preservado apenas para consulta'
                          : 'Chat direto somente texto · Tempo real'}
                      </p>
                    )}
                  </div>
                </div>

                {activeConversationId && (
                  <button
                    type="button"
                    data-testid="admin-header-delete-conversation-btn"
                    onClick={() =>
                      setDeleteConvTarget({
                        id: activeConversationId,
                        name: activeChatName,
                      })
                    }
                    title="Excluir conversa por inteiro"
                    aria-label={`Excluir conversa inteira com ${activeChatName}`}
                    className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-2.5 text-[11px] font-medium text-mq-muted transition-colors hover:border-red-400/60 hover:text-red-300"
                  >
                    <Trash2 size={13} aria-hidden="true" />
                    <span className="hidden sm:inline">Excluir conversa</span>
                  </button>
                )}
              </header>

              {/* Histórico com rolagem isolada */}
              <div className="mq-scroll-isolated flex min-h-0 flex-1 flex-col gap-2.5 p-3.5 sm:p-4">
                {loadingThread ? (
                  <div className="flex flex-1 items-center justify-center gap-2 text-xs text-mq-muted">
                    <Loader2 size={15} className="animate-spin text-mq-gold" />
                    <span>Carregando mensagens...</span>
                  </div>
                ) : (thread?.items ?? []).length === 0 ? (
                  <div className="flex flex-1 flex-col items-center justify-center gap-1.5 text-center text-xs text-mq-muted">
                    <MessageSquare size={20} className="text-mq-gold/60" />
                    <span>
                      Envie a primeira mensagem de texto para {activeChatName}.
                    </span>
                  </div>
                ) : (
                  (thread?.items ?? []).map((msg) => {
                    const isMine = msg.senderRole === 'admin';
                    return (
                      <div
                        key={msg.id}
                        data-testid={`dm-bubble-${msg.id}`}
                        className={`group flex w-full ${
                          isMine ? 'justify-end' : 'justify-start'
                        }`}
                      >
                        <div
                          className={`relative flex max-w-[85%] flex-col gap-1 rounded-2xl px-3.5 py-2.5 sm:max-w-[72%] ${
                            isMine
                              ? 'rounded-br-sm bg-mq-gold text-mq-black'
                              : 'rounded-bl-sm border border-mq-border bg-mq-charcoal text-mq-white'
                          }`}
                        >
                          <p className="whitespace-pre-wrap break-words text-xs leading-relaxed sm:text-[13px]">
                            {msg.content}
                          </p>
                          <div
                            className={`flex items-center justify-end gap-2 text-[10px] ${
                              isMine ? 'text-mq-black/75' : 'text-mq-muted'
                            }`}
                          >
                            <span className="font-mono tabular-nums">
                              {formatMessageBubbleTime(msg.createdAt)}
                            </span>
                            {isMine && (
                              <CheckCheck
                                size={12}
                                className={
                                  msg.isReadByRecipient
                                    ? 'text-mq-black'
                                    : 'text-mq-black/45'
                                }
                                aria-label={
                                  msg.isReadByRecipient
                                    ? 'Lida pela cliente'
                                    : 'Enviada'
                                }
                              />
                            )}
                            <button
                              type="button"
                              data-testid={`dm-delete-for-me-${msg.id}`}
                              disabled={deletingMessageId === msg.id}
                              onClick={() => {
                                void handleDeleteForMe(msg.id);
                              }}
                              title="Excluir para mim"
                              aria-label="Excluir mensagem para mim"
                              className={`inline-flex h-5 w-5 items-center justify-center rounded transition-colors ${
                                isMine
                                  ? 'hover:bg-mq-black/15'
                                  : 'hover:bg-mq-black/60 hover:text-red-300'
                              }`}
                            >
                              <Trash2 size={11} aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
                {activeRemoteTyping && (
                  <div
                    data-testid="admin-dm-typing-bubble"
                    className="flex w-full justify-start"
                  >
                    <div className="inline-flex items-center gap-2 rounded-2xl rounded-bl-sm border border-mq-gold/40 bg-mq-charcoal px-3.5 py-2 text-xs text-mq-gold">
                      <span className="inline-flex items-center gap-1" aria-hidden="true">
                        <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-mq-gold [animation-delay:-0.25s]" />
                        <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-mq-gold [animation-delay:-0.12s]" />
                        <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-mq-gold" />
                      </span>
                      <span className="font-medium">
                        {formatTypingBubbleText('client', activeRemoteTyping.senderName || activeChatName)}
                      </span>
                    </div>
                  </div>
                )}
                <div ref={messagesEndRef} />
              </div>

              {/* Rodapé: Banner travado para conta excluída OU Compositor somente texto */}
              {isDeletedAccountChat ? (
                <div
                  data-testid="dm-deleted-client-banner"
                  className="flex shrink-0 items-center justify-center gap-2 border-t border-amber-400/35 bg-amber-950/35 px-4 py-3 text-center text-xs font-medium text-amber-200"
                >
                  <Lock size={14} className="shrink-0 text-amber-300" aria-hidden="true" />
                  <span>
                    Este cliente excluiu a conta — não é mais possível enviar mensagens.
                  </span>
                </div>
              ) : (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleSend();
                  }}
                  className="flex shrink-0 flex-col gap-1.5 border-t border-mq-border bg-mq-charcoal px-3.5 py-2.5"
                >
                  <div className="flex items-end gap-2">
                    <textarea
                      rows={1}
                      data-testid="admin-dm-input"
                      maxLength={DIRECT_MESSAGE_MAX_LENGTH}
                      value={draft}
                      onChange={(e) => {
                        const val = e.target.value;
                        setDraft(val);
                        notifyTyping(activeTypingTarget, val.trim().length > 0);
                      }}
                      onBlur={() => stopTyping(activeTypingTarget)}
                      onKeyDown={handleComposerKeyDown}
                      placeholder="Digite uma mensagem de texto..."
                      className="max-h-28 min-h-[40px] flex-1 resize-none rounded-xl border border-mq-border bg-mq-black px-3 py-2.5 text-xs text-mq-white placeholder:text-mq-muted/65 focus:border-mq-gold focus:outline-none"
                    />
                    <button
                      type="submit"
                      data-testid="admin-dm-send-btn"
                      disabled={!canSendText}
                      aria-label="Enviar mensagem"
                      className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-mq-gold px-4 text-xs font-bold text-mq-black transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {sending ? (
                        <Loader2 size={14} className="animate-spin" />
                      ) : (
                        <Send size={14} aria-hidden="true" />
                      )}
                      <span className="hidden sm:inline">Enviar</span>
                    </button>
                  </div>
                  {draft.trim().length > 0 && !hasAtLeastOneLetter(draft) && (
                    <p
                      data-testid="dm-letter-required-hint"
                      className="text-[11px] text-amber-300"
                    >
                      Escreva ao menos uma letra para enviar a mensagem.
                    </p>
                  )}
                </form>
              )}
            </>
          )}
        </section>
      )}

      {/* Modal Nova Conversa (somente clientes cadastradas via admin_list_selectable_clients) */}
      {newChatOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="new-chat-modal-title"
          data-testid="admin-new-chat-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3"
          onClick={() => setNewChatOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[82dvh] w-full max-w-md flex-col overflow-hidden rounded-2xl border border-mq-gold/50 bg-mq-charcoal shadow-2xl"
          >
            <header className="flex shrink-0 items-center justify-between border-b border-mq-border bg-mq-black px-4 py-3">
              <div>
                <h2
                  id="new-chat-modal-title"
                  className="font-display text-base font-semibold text-mq-white"
                >
                  Nova Conversa
                </h2>
                <p className="text-[11px] text-mq-muted">
                  Selecione uma cliente cadastrada ativa.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setNewChatOpen(false)}
                aria-label="Fechar"
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted hover:text-mq-white"
              >
                <X size={15} aria-hidden="true" />
              </button>
            </header>

            <div className="shrink-0 border-b border-mq-border px-3.5 py-2.5">
              <div className="relative">
                <Search
                  size={14}
                  className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-mq-muted"
                />
                <input
                  type="search"
                  data-testid="admin-new-chat-search"
                  value={newChatSearch}
                  onChange={(e) => setNewChatSearch(e.target.value)}
                  placeholder="Buscar por nome, telefone ou CPF..."
                  className="h-9 w-full rounded-lg border border-mq-border bg-mq-black pr-3 pl-9 text-xs text-mq-white placeholder:text-mq-muted/65 focus:border-mq-gold focus:outline-none"
                />
              </div>
            </div>

            <div className="mq-scroll-isolated flex min-h-0 flex-1 flex-col gap-1.5 p-3">
              {loadingSelectable ? (
                <div className="flex items-center justify-center gap-2 py-8 text-xs text-mq-muted">
                  <Loader2 size={14} className="animate-spin text-mq-gold" />
                  <span>Buscando clientes...</span>
                </div>
              ) : filteredSelectableClients.length === 0 ? (
                <p className="py-8 text-center text-xs text-mq-muted">
                  Nenhuma cliente ativa encontrada.
                </p>
              ) : (
                filteredSelectableClients.map((client) => (
                  <button
                    key={client.id}
                    type="button"
                    data-testid={`new-chat-client-${client.id}`}
                    onClick={() => handleSelectNewClient(client)}
                    className="flex w-full items-center justify-between gap-2 rounded-xl border border-mq-border bg-mq-black px-3 py-2.5 text-left transition-colors hover:border-mq-gold/60"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-mq-white">
                        {client.fullName}
                      </p>
                      <p className="truncate font-mono text-[11px] text-mq-muted">
                        {client.phone || client.email}
                      </p>
                    </div>
                    <span className="shrink-0 rounded-md border border-mq-gold/45 bg-mq-gold/10 px-2 py-1 text-[10px] font-semibold text-mq-gold">
                      Conversar
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Modal de Confirmação: Excluir conversa por inteiro */}
      {deleteConvTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="admin-delete-conv-title"
          data-testid="admin-delete-conversation-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3"
          onClick={() => {
            if (!deletingConversation) setDeleteConvTarget(null);
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl border border-red-400/45 bg-mq-charcoal p-4 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2 text-red-300">
                <Trash2 size={16} aria-hidden="true" />
                <h2
                  id="admin-delete-conv-title"
                  className="font-display text-base font-semibold text-mq-white"
                >
                  Excluir conversa por inteiro?
                </h2>
              </div>
              <button
                type="button"
                disabled={deletingConversation}
                onClick={() => setDeleteConvTarget(null)}
                aria-label="Cancelar"
                className="flex h-7 w-7 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-muted hover:text-mq-white"
              >
                <X size={14} aria-hidden="true" />
              </button>
            </div>
            <p className="mt-2.5 text-xs leading-relaxed text-mq-muted">
              Todas as mensagens da conversa com{' '}
              <strong className="text-mq-white">{deleteConvTarget.name}</strong>{' '}
              serão removidas de uma só vez da sua visualização. A cliente continuará
              vendo normalmente a própria cópia.
            </p>
            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={deletingConversation}
                onClick={() => setDeleteConvTarget(null)}
                className="h-9 rounded-lg border border-mq-border bg-mq-black px-3.5 text-xs font-semibold text-mq-white hover:border-mq-gold/50 disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                data-testid="admin-confirm-delete-conversation-btn"
                disabled={deletingConversation}
                onClick={() => {
                  void handleConfirmDeleteConversation();
                }}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-red-600 px-3.5 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-50"
              >
                {deletingConversation ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : (
                  <Trash2 size={13} aria-hidden="true" />
                )}
                <span>{deletingConversation ? 'Excluindo...' : 'Excluir conversa'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
