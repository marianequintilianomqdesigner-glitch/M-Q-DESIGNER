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
  Loader2,
  MessageSquare,
  ReceiptText,
  RefreshCw,
  Send,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { useAdaptiveDeviceShell } from '../../hooks/useAdaptiveDeviceShell';
import { getSupabaseClient } from '../../lib/supabase';
import {
  deleteMessageForMe,
  getConversationMessages,
  listAvailableAdminsForClient,
  listMyConversations,
  sendDirectMessage,
  subscribeDirectMessagesUpdated,
  type AvailableAdminOption,
  type ConversationMessagesPayload,
  type DirectConversationSummary,
  type DirectMessageItem,
} from '../../services/directMessagesService';
import {
  DIRECT_MESSAGE_MAX_LENGTH,
  formatMessageBubbleTime,
  hasAtLeastOneLetter,
} from '../../utils/messaging';
import { toast } from '../../utils/toastBus';
import { ClientMessagesReceiptsView } from '../client/ClientMessagesReceiptsView';

interface ClientMessagesCenterProps {
  readonly clientId: string;
  readonly clientName: string;
  readonly initialConversationId?: string | null;
}

type ClientMessagesTab = 'chat' | 'receipts';

export function ClientMessagesCenter({
  clientId,
  clientName,
  initialConversationId = null,
}: ClientMessagesCenterProps) {
  const { shellMode } = useAdaptiveDeviceShell();
  const isDesktop = shellMode === 'desktop';

  const [sectionTab, setSectionTab] = useState<ClientMessagesTab>('chat');
  const [admins, setAdmins] = useState<AvailableAdminOption[]>([]);
  const [conversations, setConversations] = useState<DirectConversationSummary[]>([]);
  const [loadingInit, setLoadingInit] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const [selectedAdminId, setSelectedAdminId] = useState<string | null>(null);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(
    initialConversationId,
  );
  const [mobileChatOpen, setMobileChatOpen] = useState<boolean>(
    Boolean(initialConversationId),
  );

  const [thread, setThread] = useState<ConversationMessagesPayload | null>(null);
  const [loadingThread, setLoadingThread] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [deletingMessageId, setDeletingMessageId] = useState<string | null>(null);

  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadInbox = useCallback(
    async (silent = false) => {
      if (silent) setRefreshing(true);
      else setLoadingInit(true);
      try {
        const [adminsList, convsRes] = await Promise.all([
          listAvailableAdminsForClient(),
          listMyConversations({ roleHint: 'client' }),
        ]);
        setAdmins(adminsList);
        setConversations(convsRes.items);

        // Auto-seleciona automaticamente quando há 1 único administrador
        if (!selectedAdminId && !activeConversationId) {
          if (initialConversationId) {
            const found = convsRes.items.find(
              (c) => c.id === initialConversationId,
            );
            if (found) {
              setActiveConversationId(found.id);
              setSelectedAdminId(found.adminId);
              setMobileChatOpen(true);
            }
          } else if (adminsList.length === 1) {
            const onlyAdmin = adminsList[0];
            setSelectedAdminId(onlyAdmin.id);
            const existing = convsRes.items.find(
              (c) => c.adminId === onlyAdmin.id,
            );
            if (existing) setActiveConversationId(existing.id);
            if (isDesktop) setMobileChatOpen(true);
          } else if (isDesktop && convsRes.items.length > 0) {
            setActiveConversationId(convsRes.items[0].id);
            setSelectedAdminId(convsRes.items[0].adminId);
          }
        }
      } catch (err) {
        if (!silent) {
          toast.error(
            err instanceof Error
              ? err.message
              : 'Não foi possível carregar suas conversas com o estúdio.',
          );
        }
      } finally {
        setLoadingInit(false);
        setRefreshing(false);
      }
    },
    [selectedAdminId, activeConversationId, initialConversationId, isDesktop],
  );

  const loadThread = useCallback(async (conversationId: string, silent = false) => {
    if (!silent) setLoadingThread(true);
    try {
      const res = await getConversationMessages(conversationId, {
        roleHint: 'client',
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
            : 'Não foi possível carregar as mensagens.',
        );
      }
    } finally {
      if (!silent) setLoadingThread(false);
    }
  }, []);

  useEffect(() => {
    void loadInbox(false);
  }, [loadInbox]);

  useEffect(() => {
    if (activeConversationId) {
      void loadThread(activeConversationId, false);
    } else {
      setThread(null);
    }
  }, [activeConversationId, loadThread]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [thread?.items.length]);

  useEffect(() => {
    const scheduleRefresh = () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      debounceRef.current = setTimeout(() => {
        void loadInbox(true);
        if (activeConversationId) {
          void loadThread(activeConversationId, true);
        }
      }, 300);
    };

    const unsubLocal = subscribeDirectMessagesUpdated(scheduleRefresh);
    const client = getSupabaseClient();
    const channel = client
      ? client
          .channel(`mq-client-direct-messages-${clientId}`)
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
          .subscribe()
      : null;

    return () => {
      unsubLocal();
      if (debounceRef.current) clearTimeout(debounceRef.current);
      if (client && channel) {
        void client.removeChannel(channel);
      }
    };
  }, [clientId, loadInbox, loadThread, activeConversationId]);

  const selectAdmin = (admin: AvailableAdminOption) => {
    setSelectedAdminId(admin.id);
    const existing = conversations.find((c) => c.adminId === admin.id);
    setActiveConversationId(existing?.id ?? null);
    setMobileChatOpen(true);
  };

  const activeAdmin = useMemo(() => {
    if (selectedAdminId) {
      return admins.find((a) => a.id === selectedAdminId) ?? null;
    }
    if (activeConversationId) {
      const conv = conversations.find((c) => c.id === activeConversationId);
      if (conv) {
        return (
          admins.find((a) => a.id === conv.adminId) ?? {
            id: conv.adminId,
            fullName: conv.counterpartName,
            role: 'owner' as const,
          }
        );
      }
    }
    return admins.length === 1 ? admins[0] : null;
  }, [admins, selectedAdminId, activeConversationId, conversations]);

  const totalChatUnread = useMemo(
    () => conversations.reduce((acc, c) => acc + c.unreadCount, 0),
    [conversations],
  );

  const canSendText =
    hasAtLeastOneLetter(draft) && !sending && Boolean(activeAdmin);

  const handleSend = async () => {
    if (!canSendText || !activeAdmin) return;
    const content = draft.trim();
    setSending(true);
    try {
      const result = await sendDirectMessage({
        content,
        targetAdminId: activeAdmin.id,
        senderRoleHint: 'client',
      });
      setDraft('');
      const nextConvId = result.conversationId || activeConversationId;
      if (nextConvId) {
        setActiveConversationId(nextConvId);
        setThread((prev) => {
          const optimistic: DirectMessageItem = {
            id: result.messageId,
            senderId: clientId,
            senderRole: 'client',
            content: result.content,
            isReadByRecipient: false,
            readAt: null,
            createdAt: result.createdAt,
          };
          if (!prev || prev.conversationId !== nextConvId) {
            return {
              conversationId: nextConvId,
              adminId: activeAdmin.id,
              clientId,
              counterpartName: activeAdmin.fullName,
              clientAccountDeleted: false,
              scope: 'client',
              items: [optimistic],
              total: 1,
            };
          }
          if (prev.items.some((m) => m.id === result.messageId)) return prev;
          return {
            ...prev,
            items: [...prev.items, optimistic],
            total: prev.total + 1,
          };
        });
      }
      void loadInbox(true);
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : 'Não foi possível enviar sua mensagem.',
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
      await deleteMessageForMe(messageId, { roleHint: 'client' });
      toast.info('Mensagem excluída da sua visualização.');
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

  const showSidebarList =
    isDesktop || (admins.length > 1 && !mobileChatOpen);
  const showChatArea =
    isDesktop || admins.length <= 1 || mobileChatOpen;

  return (
    <div
      data-testid="client-messages-center"
      className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-mq-black text-mq-white"
    >
      {/* Barra superior com alternância entre Conversas com o Estúdio e Recibos */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-mq-border bg-mq-charcoal px-3 py-2 lg:px-4">
        <div
          role="tablist"
          aria-label="Seções de mensagens"
          className="grid flex-1 grid-cols-2 gap-1 rounded-lg border border-mq-border bg-mq-black p-1 sm:max-w-md"
        >
          <button
            type="button"
            role="tab"
            aria-selected={sectionTab === 'chat'}
            data-testid="client-messages-tab-chat"
            onClick={() => setSectionTab('chat')}
            className={`flex min-h-[34px] items-center justify-center gap-1.5 rounded-md px-2.5 text-xs font-semibold transition-colors ${
              sectionTab === 'chat'
                ? 'bg-mq-gold text-mq-black'
                : 'text-mq-muted hover:text-mq-white'
            }`}
          >
            <MessageSquare size={13} aria-hidden="true" />
            <span>Conversas</span>
            {totalChatUnread > 0 && (
              <span
                className={`inline-flex min-w-[18px] items-center justify-center rounded-full px-1.5 text-[10px] font-bold ${
                  sectionTab === 'chat'
                    ? 'bg-mq-black text-mq-gold'
                    : 'bg-mq-gold text-mq-black'
                }`}
              >
                {totalChatUnread}
              </span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={sectionTab === 'receipts'}
            data-testid="client-messages-tab-receipts"
            onClick={() => setSectionTab('receipts')}
            className={`flex min-h-[34px] items-center justify-center gap-1.5 rounded-md px-2.5 text-xs font-semibold transition-colors ${
              sectionTab === 'receipts'
                ? 'bg-mq-gold text-mq-black'
                : 'text-mq-muted hover:text-mq-white'
            }`}
          >
            <ReceiptText size={13} aria-hidden="true" />
            <span>Recibos e Avisos</span>
          </button>
        </div>

        {sectionTab === 'chat' && (
          <button
            type="button"
            onClick={() => {
              void loadInbox(true);
              if (activeConversationId) void loadThread(activeConversationId, true);
            }}
            aria-label="Atualizar conversas"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-muted hover:border-mq-gold/60 hover:text-mq-gold"
          >
            <RefreshCw
              size={14}
              className={refreshing ? 'animate-spin text-mq-gold' : ''}
              aria-hidden="true"
            />
          </button>
        )}
      </div>

      {sectionTab === 'receipts' ? (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <ClientMessagesReceiptsView
            clientId={clientId}
            clientName={clientName}
          />
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* Lista de Administradores / Conversas */}
          {showSidebarList && (
            <aside
              aria-label="Escolha com quem deseja falar"
              className={`flex min-h-0 flex-col overflow-hidden border-mq-border bg-mq-charcoal/80 ${
                isDesktop ? 'w-[300px] shrink-0 border-r' : 'w-full flex-1'
              }`}
            >
              <div className="shrink-0 border-b border-mq-border px-3.5 py-2.5">
                <p className="text-xs font-semibold text-mq-gold">
                  {admins.length > 1
                    ? 'Escolha com quem deseja falar'
                    : 'Atendimento do Estúdio'}
                </p>
                <p className="mt-0.5 text-[11px] text-mq-muted">
                  Mensagens diretas por texto com a equipe Mariane Quintiliano.
                </p>
              </div>

              <div className="mq-scroll-isolated flex min-h-0 flex-1 flex-col gap-1.5 p-2.5">
                {loadingInit ? (
                  <div className="flex flex-1 items-center justify-center gap-2 text-xs text-mq-muted">
                    <Loader2 size={14} className="animate-spin text-mq-gold" />
                    <span>Carregando atendimento...</span>
                  </div>
                ) : admins.length === 0 ? (
                  <p className="py-8 text-center text-xs text-mq-muted">
                    Nenhum canal administrativo disponível no momento.
                  </p>
                ) : (
                  admins.map((admin) => {
                    const conv = conversations.find(
                      (c) => c.adminId === admin.id,
                    );
                    const isSelected = activeAdmin?.id === admin.id;
                    return (
                      <button
                        key={admin.id}
                        type="button"
                        data-testid={`client-admin-option-${admin.id}`}
                        onClick={() => selectAdmin(admin)}
                        className={`flex w-full shrink-0 items-center justify-between gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-colors ${
                          isSelected
                            ? 'border-mq-gold bg-mq-black'
                            : 'border-mq-border bg-mq-black/55 hover:border-mq-gold/45'
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-gold/45 bg-mq-charcoal text-mq-gold">
                            <ShieldCheck size={16} aria-hidden="true" />
                          </span>
                          <div className="min-w-0">
                            <p className="truncate text-xs font-semibold text-mq-white">
                              {admin.fullName}
                            </p>
                            <p className="truncate text-[11px] text-mq-muted">
                              {conv?.lastMessagePreview ||
                                (admin.role === 'owner'
                                  ? 'Proprietária · Nail Designer'
                                  : 'Administração do Estúdio')}
                            </p>
                          </div>
                        </div>

                        {conv && conv.unreadCount > 0 && (
                          <span className="inline-flex h-5 min-w-[20px] shrink-0 items-center justify-center rounded-full bg-mq-gold px-1.5 text-[10px] font-bold text-mq-black">
                            {conv.unreadCount}
                          </span>
                        )}
                      </button>
                    );
                  })
                )}
              </div>
            </aside>
          )}

          {/* Área de Chat da Cliente */}
          {showChatArea && (
            <section
              aria-label="Conversa com a administração"
              className="flex min-h-0 flex-1 flex-col overflow-hidden bg-mq-black"
            >
              {!activeAdmin ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
                  <MessageSquare size={22} className="text-mq-gold/70" />
                  <p className="text-sm font-semibold text-mq-white">
                    Escolha com quem deseja falar
                  </p>
                  <p className="max-w-xs text-xs text-mq-muted">
                    Selecione uma profissional da equipe ao lado para iniciar
                    ou continuar sua conversa.
                  </p>
                </div>
              ) : (
                <>
                  <header className="flex shrink-0 items-center gap-2.5 border-b border-mq-border bg-mq-charcoal px-3.5 py-2.5">
                    {!isDesktop && admins.length > 1 && (
                      <button
                        type="button"
                        data-testid="client-messages-mobile-back"
                        onClick={() => setMobileChatOpen(false)}
                        aria-label="Voltar para escolha de atendimento"
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-white"
                      >
                        <ArrowLeft size={16} aria-hidden="true" />
                      </button>
                    )}
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-gold/45 bg-mq-black text-mq-gold">
                      <ShieldCheck size={16} aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <h2 className="truncate text-sm font-semibold text-mq-white">
                        {activeAdmin.fullName}
                      </h2>
                      <p className="truncate text-[11px] text-mq-muted">
                        {activeAdmin.role === 'owner'
                          ? 'Proprietária · Chat direto somente texto'
                          : 'Administração · Chat direto somente texto'}
                      </p>
                    </div>
                  </header>

                  <div className="mq-scroll-isolated flex min-h-0 flex-1 flex-col gap-2.5 p-3.5 sm:p-4">
                    {loadingThread ? (
                      <div className="flex flex-1 items-center justify-center gap-2 text-xs text-mq-muted">
                        <Loader2 size={14} className="animate-spin text-mq-gold" />
                        <span>Carregando mensagens...</span>
                      </div>
                    ) : (thread?.items ?? []).length === 0 ? (
                      <div className="flex flex-1 flex-col items-center justify-center gap-1.5 text-center text-xs text-mq-muted">
                        <MessageSquare size={20} className="text-mq-gold/60" />
                        <span>
                          Envie uma mensagem para iniciar a conversa com{' '}
                          <strong className="text-mq-white">
                            {activeAdmin.fullName}
                          </strong>
                          .
                        </span>
                      </div>
                    ) : (
                      (thread?.items ?? []).map((msg) => {
                        const isMine = msg.senderRole === 'client';
                        return (
                          <div
                            key={msg.id}
                            data-testid={`client-dm-bubble-${msg.id}`}
                            className={`flex w-full ${
                              isMine ? 'justify-end' : 'justify-start'
                            }`}
                          >
                            <div
                              className={`flex max-w-[85%] flex-col gap-1 rounded-2xl px-3.5 py-2.5 sm:max-w-[72%] ${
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
                                        ? 'Lida pelo estúdio'
                                        : 'Enviada'
                                    }
                                  />
                                )}
                                <button
                                  type="button"
                                  data-testid={`client-dm-delete-${msg.id}`}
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
                    <div ref={messagesEndRef} />
                  </div>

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
                        data-testid="client-dm-input"
                        maxLength={DIRECT_MESSAGE_MAX_LENGTH}
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                        onKeyDown={handleComposerKeyDown}
                        placeholder="Digite sua mensagem para o estúdio..."
                        className="max-h-28 min-h-[40px] flex-1 resize-none rounded-xl border border-mq-border bg-mq-black px-3 py-2.5 text-xs text-mq-white placeholder:text-mq-muted/65 focus:border-mq-gold focus:outline-none"
                      />
                      <button
                        type="submit"
                        data-testid="client-dm-send-btn"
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
                        data-testid="client-dm-letter-required-hint"
                        className="text-[11px] text-amber-300"
                      >
                        Escreva ao menos uma letra para enviar a mensagem.
                      </p>
                    )}
                  </form>
                </>
              )}
            </section>
          )}
        </div>
      )}
    </div>
  );
}
