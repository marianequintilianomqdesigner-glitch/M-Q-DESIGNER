import { useMemo, useState, type FormEvent } from 'react';
import {
  Check,
  Instagram,
  MessageCircle,
  Pencil,
  Search,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import {
  createAdminPreRegisteredClient,
  deleteAdminPreRegisteredClient,
  fetchAdminPreRegisteredClients,
  updateAdminPreRegisteredClient,
} from '../../services/appointmentsService';
import type {
  PreRegisteredClientRecord,
  PreRegistrationContactChannel,
} from '../../utils/scheduling';
import { useAdaptiveDeviceShell } from '../../hooks/useAdaptiveDeviceShell';
import { useAutoDismiss } from '../../hooks/useAutoDismiss';
import { formatPhone, isValidPhone } from '../../utils/validators';

export const INSTAGRAM_PREREG_HELPER_TEXT =
  'Cliente via Instagram — será salvo apenas com o primeiro nome; o telefone será preenchido pelo cliente ao concluir o cadastro pelo link único.';

interface ContactChannelSelectorProps {
  readonly value: PreRegistrationContactChannel;
  readonly onChange: (channel: PreRegistrationContactChannel) => void;
  readonly testIdPrefix?: string;
  readonly compact?: boolean;
}

/**
 * Seletor visual com ícones claros: [ WhatsApp ] | [ Instagram ]
 * Identidade visual Mariane Quintiliano (#1C1C1C / #2A2A2A / #D4AF55 / #F7F7F5).
 */
export function ContactChannelSelector({
  value,
  onChange,
  testIdPrefix = 'prereg-channel',
  compact = false,
}: ContactChannelSelectorProps) {
  const heightCls = compact ? 'min-h-[34px] text-[11px]' : 'min-h-[40px] text-xs';
  return (
    <div
      role="radiogroup"
      aria-label="Canal de contato do pré-cadastro"
      className="grid grid-cols-2 gap-1.5 rounded-lg border border-mq-border bg-mq-black p-1"
    >
      <button
        type="button"
        role="radio"
        aria-checked={value === 'whatsapp'}
        data-testid={`${testIdPrefix}-whatsapp`}
        onClick={() => onChange('whatsapp')}
        className={`inline-flex ${heightCls} items-center justify-center gap-1.5 rounded-md border px-2.5 font-semibold transition-colors ${
          value === 'whatsapp'
            ? 'border-emerald-400/65 bg-emerald-950/55 text-emerald-200'
            : 'border-transparent bg-transparent text-mq-muted hover:text-mq-white'
        }`}
      >
        <MessageCircle
          size={compact ? 13 : 14}
          className={value === 'whatsapp' ? 'text-emerald-300' : 'text-mq-muted'}
          aria-hidden="true"
        />
        <span>WhatsApp</span>
      </button>

      <button
        type="button"
        role="radio"
        aria-checked={value === 'instagram'}
        data-testid={`${testIdPrefix}-instagram`}
        onClick={() => onChange('instagram')}
        className={`inline-flex ${heightCls} items-center justify-center gap-1.5 rounded-md border px-2.5 font-semibold transition-colors ${
          value === 'instagram'
            ? 'border-mq-gold/75 bg-mq-gold/15 text-mq-gold'
            : 'border-transparent bg-transparent text-mq-muted hover:text-mq-white'
        }`}
      >
        <Instagram
          size={compact ? 13 : 14}
          className={value === 'instagram' ? 'text-mq-gold' : 'text-mq-muted'}
          aria-hidden="true"
        />
        <span>Instagram</span>
      </button>
    </div>
  );
}

interface ContactChannelBadgeProps {
  readonly channel: PreRegistrationContactChannel;
  readonly className?: string;
}

/**
 * Badge discreto indicando canal de origem do pré-cadastro (WhatsApp ou Instagram).
 */
export function ContactChannelBadge({
  channel,
  className = '',
}: ContactChannelBadgeProps) {
  const isInstagram = channel === 'instagram';
  return (
    <span
      data-testid={`channel-badge-${channel}`}
      className={`inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
        isInstagram
          ? 'border-mq-gold/45 bg-mq-gold/10 text-mq-gold'
          : 'border-emerald-500/45 bg-emerald-950/40 text-emerald-300'
      } ${className}`}
    >
      {isInstagram ? (
        <Instagram size={10} aria-hidden="true" />
      ) : (
        <MessageCircle size={10} aria-hidden="true" />
      )}
      <span>{isInstagram ? 'Instagram' : 'WhatsApp'}</span>
    </span>
  );
}

interface AdminPreRegistrationModalProps {
  readonly open: boolean;
  readonly sessionToken: string | null;
  readonly preRegisteredClients: readonly PreRegisteredClientRecord[];
  readonly onClose: () => void;
  readonly onChanged: (
    nextList: PreRegisteredClientRecord[],
    feedbackMessage?: string,
  ) => void;
  readonly onSchedulePreClient?: (preId: string) => void;
}

/**
 * Modal reutilizável de Pré-cadastro Rápido (WhatsApp ou Instagram) com busca,
 * badge de canal, edição inline e exclusão segura antes da ativação da conta.
 * Compartilhado entre a aba Clientes (CRM) e Gestão de Agenda.
 */
export function AdminPreRegistrationModal({
  open,
  sessionToken,
  preRegisteredClients,
  onClose,
  onChanged,
  onSchedulePreClient,
}: AdminPreRegistrationModalProps) {
  const { shellMode } = useAdaptiveDeviceShell();
  const isDesktop = shellMode === 'desktop';
  const [channel, setChannel] =
    useState<PreRegistrationContactChannel>('whatsapp');
  const [firstName, setFirstName] = useState<string>('');
  const [phone, setPhone] = useState<string>('');
  const [saving, setSaving] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>('');

  useAutoDismiss(successMsg, () => setSuccessMsg(null));
  useAutoDismiss(errorMsg, () => setErrorMsg(null), 6000);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState<string>('');
  const [editingChannel, setEditingChannel] =
    useState<PreRegistrationContactChannel>('whatsapp');
  const [editingPhone, setEditingPhone] = useState<string>('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyRowId, setBusyRowId] = useState<string | null>(null);

  const filteredList = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) {
      return preRegisteredClients.filter(
        (item) => (item.status ?? 'pending') === 'pending',
      );
    }
    return preRegisteredClients.filter((item) => {
      if ((item.status ?? 'pending') !== 'pending') return false;
      const hay =
        `${item.firstName} ${item.phone ?? ''} ${item.contactChannel}`.toLowerCase();
      return hay.includes(q);
    });
  }, [preRegisteredClients, searchQuery]);

  if (!open) return null;

  const pendingCount = preRegisteredClients.filter(
    (p) => (p.status ?? 'pending') === 'pending' && !p.claimedUserId,
  ).length;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMsg(null);
    const cleanName = firstName.trim();
    if (cleanName.length < 2) {
      setErrorMsg('Informe o primeiro nome da cliente.');
      return;
    }
    if (channel === 'whatsapp' && !isValidPhone(phone)) {
      setErrorMsg('Informe um telefone/WhatsApp válido com DDD.');
      return;
    }

    setSaving(true);
    try {
      const created = await createAdminPreRegisteredClient(sessionToken, {
        firstName: cleanName,
        contactChannel: channel,
        phone: channel === 'whatsapp' ? phone : null,
      });
      const freshList = await fetchAdminPreRegisteredClients(sessionToken).catch(
        () => [
          created,
          ...preRegisteredClients.filter((item) => item.id !== created.id),
        ],
      );
      const deduped = freshList.some((item) => item.id === created.id)
        ? freshList
        : [created, ...freshList];
      const msg = `Pré-cadastro de ${created.firstName} (${created.contactChannel === 'instagram' ? 'Instagram' : 'WhatsApp'}) salvo com sucesso.`;
      setFirstName('');
      setPhone('');
      setSuccessMsg(msg);
      onChanged(deduped, msg);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Não foi possível salvar o pré-cadastro.',
      );
    } finally {
      setSaving(false);
    }
  };

  const startInlineEdit = (pre: PreRegisteredClientRecord) => {
    if (pre.claimedUserId) return;
    setConfirmDeleteId(null);
    setErrorMsg(null);
    setEditingId(pre.id);
    setEditingName(pre.firstName);
    setEditingChannel(pre.contactChannel);
    setEditingPhone(pre.phone ?? '');
  };

  const handleSaveInlineEdit = async (pre: PreRegisteredClientRecord) => {
    if (pre.claimedUserId) return;
    const cleanName = editingName.trim();
    const cleanPhone =
      editingChannel === 'whatsapp' ? formatPhone(editingPhone) : null;
    if (cleanName.length < 2) {
      setErrorMsg('Informe o primeiro nome da cliente (mínimo 2 letras).');
      return;
    }
    if (editingChannel === 'whatsapp' && !isValidPhone(cleanPhone ?? '')) {
      setErrorMsg('Informe um WhatsApp válido com DDD.');
      return;
    }

    setBusyRowId(pre.id);
    setErrorMsg(null);
    try {
      const updated = await updateAdminPreRegisteredClient(sessionToken, {
        preRegisteredClientId: pre.id,
        firstName: cleanName,
        contactChannel: editingChannel,
        phone: cleanPhone,
      });
      setEditingId(null);
      const freshList = await fetchAdminPreRegisteredClients(sessionToken).catch(
        () =>
          preRegisteredClients.map((item) =>
            item.id === pre.id ? updated : item,
          ),
      );
      const msg = 'Pré-cadastro atualizado com sucesso.';
      setSuccessMsg(msg);
      onChanged(freshList, msg);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Falha ao editar pré-cadastro.',
      );
    } finally {
      setBusyRowId(null);
    }
  };

  const handleDelete = async (pre: PreRegisteredClientRecord) => {
    if (
      pre.claimedUserId ||
      (pre.status ?? 'pending') !== 'pending' ||
      confirmDeleteId !== pre.id
    ) {
      return;
    }
    setBusyRowId(pre.id);
    setErrorMsg(null);
    try {
      await deleteAdminPreRegisteredClient(sessionToken, pre.id);
      setConfirmDeleteId(null);
      if (editingId === pre.id) {
        setEditingId(null);
      }
      const freshList = await fetchAdminPreRegisteredClients(sessionToken).catch(
        () =>
          preRegisteredClients.map((item) =>
            item.id === pre.id ? { ...item, status: 'cancelled' as const } : item,
          ),
      );
      const msg = 'Pré-cadastro cancelado; histórico e vínculos preservados.';
      setSuccessMsg(msg);
      onChanged(freshList, msg);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Falha ao cancelar pré-cadastro.',
      );
    } finally {
      setBusyRowId(null);
    }
  };

  const formElement = (
    <form
      onSubmit={(event) => {
        void handleSubmit(event);
      }}
      className="space-y-3.5"
    >
      {errorMsg && (
        <p
          role="alert"
          data-testid="prereg-error-banner"
          className="rounded-lg border border-red-400/50 bg-red-950/40 px-3 py-2 text-xs text-red-200"
        >
          {errorMsg}
        </p>
      )}
      {successMsg && (
        <p
          role="status"
          data-testid="prereg-success-banner"
          className="rounded-lg border border-emerald-400/50 bg-emerald-950/40 px-3 py-2 text-xs text-emerald-200"
        >
          {successMsg}
        </p>
      )}

      <div>
        <span className="mb-1.5 block text-xs font-medium text-mq-white">
          Canal de contato
        </span>
        <ContactChannelSelector
          value={channel}
          onChange={(next) => {
            setChannel(next);
            setErrorMsg(null);
            if (next === 'instagram') {
              setPhone('');
            }
          }}
          testIdPrefix="prereg-channel"
        />
      </div>

      <div>
        <label
          htmlFor="prereg-first-name"
          className="block text-xs font-medium text-mq-white"
        >
          Primeiro Nome
        </label>
        <input
          id="prereg-first-name"
          data-testid="prereg-first-name-input"
          type="text"
          required
          placeholder="Ex.: Mariana"
          value={firstName}
          onChange={(event) => setFirstName(event.target.value)}
          className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-sm text-mq-white focus:border-mq-gold focus:outline-none"
        />
      </div>

      {channel === 'whatsapp' ? (
        <div>
          <label
            htmlFor="prereg-phone"
            className="block text-xs font-medium text-mq-white"
          >
            Telefone / WhatsApp
          </label>
          <input
            id="prereg-phone"
            data-testid="prereg-phone-input"
            type="tel"
            required
            placeholder="(69) 99999-0000"
            value={phone}
            onChange={(event) =>
              setPhone(formatPhone(event.target.value))
            }
            className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-sm text-mq-white focus:border-mq-gold focus:outline-none"
          />
        </div>
      ) : (
        <p
          data-testid="prereg-instagram-caption"
          className="rounded-lg border border-mq-gold/30 bg-mq-black px-3 py-2 text-[11px] leading-relaxed text-mq-muted"
        >
          {INSTAGRAM_PREREG_HELPER_TEXT}
        </p>
      )}

      <button
        type="submit"
        disabled={saving}
        data-testid="prereg-submit-btn"
        className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-55"
      >
        <UserPlus size={15} aria-hidden="true" />
        <span>
          {saving ? 'Salvando...' : 'Salvar pré-cadastro'}
        </span>
      </button>
    </form>
  );

  const listItemsElement = (
    <div className="space-y-1.5">
      {filteredList.length === 0 ? (
        <p className="py-6 text-center text-xs text-mq-muted">
          {preRegisteredClients.length === 0
            ? 'Nenhum pré-cadastro criado ainda.'
            : 'Nenhum pré-cadastro encontrado na busca.'}
        </p>
      ) : (
        filteredList.slice(0, isDesktop ? 30 : 12).map((pre) => {
          const isEditing = editingId === pre.id;
          const isConfirmingDelete = confirmDeleteId === pre.id;
          return (
            <div
              key={pre.id}
              data-testid={`prereg-row-${pre.id}`}
              className="rounded-lg border border-mq-border bg-mq-black px-3 py-2"
            >
              {isEditing ? (
                <div className="space-y-2">
                  <ContactChannelSelector
                    value={editingChannel}
                    onChange={(next) => {
                      setEditingChannel(next);
                      if (next === 'instagram') setEditingPhone('');
                    }}
                    testIdPrefix={`prereg-edit-channel-${pre.id}`}
                    compact
                  />
                  <div className={`grid gap-2 ${isDesktop ? 'grid-cols-2' : 'grid-cols-1'}`}>
                    <input
                      type="text"
                      data-testid={`prereg-edit-name-${pre.id}`}
                      value={editingName}
                      onChange={(e) => setEditingName(e.target.value)}
                      placeholder="Primeiro nome"
                      className={`h-9 rounded-md border border-mq-border bg-mq-charcoal px-2.5 text-xs text-mq-white focus:border-mq-gold focus:outline-none ${
                        editingChannel === 'instagram' && isDesktop
                          ? 'col-span-2'
                          : ''
                      }`}
                    />
                    {editingChannel === 'whatsapp' && (
                      <input
                        type="tel"
                        data-testid={`prereg-edit-phone-${pre.id}`}
                        value={editingPhone}
                        onChange={(e) =>
                          setEditingPhone(formatPhone(e.target.value))
                        }
                        placeholder="(69) 99999-0000"
                        className="h-9 rounded-md border border-mq-border bg-mq-charcoal px-2.5 font-mono text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                      />
                    )}
                  </div>
                  <div className="flex justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => setEditingId(null)}
                      className="rounded-md border border-mq-border px-2.5 py-1 text-[11px] text-mq-muted hover:text-mq-white"
                    >
                      Cancelar
                    </button>
                    <button
                      type="button"
                      data-testid={`prereg-save-edit-${pre.id}`}
                      disabled={busyRowId === pre.id}
                      onClick={() => {
                        void handleSaveInlineEdit(pre);
                      }}
                      className="inline-flex items-center gap-1 rounded-md bg-mq-gold px-2.5 py-1 text-[11px] font-semibold text-mq-black hover:opacity-90 disabled:opacity-50"
                    >
                      <Check size={12} aria-hidden="true" />
                      <span>Salvar</span>
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <p className="truncate text-xs font-semibold text-mq-white">
                        {pre.firstName}
                      </p>
                      <ContactChannelBadge
                        channel={pre.contactChannel}
                      />
                    </div>
                    <p className="mt-0.5 truncate font-mono text-[11px] text-mq-muted">
                      {pre.contactChannel === 'instagram'
                        ? 'Sem telefone · link único'
                        : pre.phone ?? 'Sem telefone'}
                    </p>
                  </div>
                  {pre.claimedUserId ? (
                    <span className="shrink-0 text-[10px] font-semibold text-emerald-300">
                      Ativada
                    </span>
                  ) : isConfirmingDelete ? (
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        data-testid={`prereg-confirm-delete-${pre.id}`}
                        disabled={busyRowId === pre.id}
                        onClick={() => {
                          void handleDelete(pre);
                        }}
                        className="rounded-md border border-red-400/60 bg-red-950/60 px-2 py-1 text-[11px] font-semibold text-red-200 hover:bg-red-900/70 disabled:opacity-50"
                      >
                        Confirmar
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="rounded-md border border-mq-border px-2 py-1 text-[11px] text-mq-muted hover:text-mq-white"
                      >
                        Não
                      </button>
                    </div>
                  ) : (
                    <div className="flex shrink-0 items-center gap-1">
                      {onSchedulePreClient && (
                        <button
                          type="button"
                          disabled={busyRowId === pre.id}
                          onClick={() => {
                            onClose();
                            onSchedulePreClient(pre.id);
                          }}
                          className="rounded-md border border-mq-gold/55 bg-mq-charcoal px-2.5 py-1 text-[11px] font-semibold text-mq-gold hover:bg-mq-gold hover:text-mq-black"
                        >
                          Agendar
                        </button>
                      )}
                      <button
                        type="button"
                        data-testid={`prereg-edit-btn-${pre.id}`}
                        disabled={busyRowId === pre.id}
                        onClick={() => startInlineEdit(pre)}
                        aria-label={`Editar pré-cadastro de ${pre.firstName}`}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-mq-border bg-mq-black text-mq-white hover:border-mq-gold hover:text-mq-gold disabled:opacity-50"
                      >
                        <Pencil size={12} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        data-testid={`prereg-delete-btn-${pre.id}`}
                        disabled={busyRowId === pre.id}
                        onClick={() => {
                          setEditingId(null);
                          setConfirmDeleteId(pre.id);
                        }}
                        aria-label={`Cancelar pré-cadastro de ${pre.firstName}`}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-red-400/35 bg-mq-black text-red-300 hover:bg-red-950/60 disabled:opacity-50"
                      >
                        <Trash2 size={12} aria-hidden="true" />
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })
      )}
    </div>
  );

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Pré-cadastro de cliente"
      data-testid="admin-prereg-modal"
      className={`fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-xs ${
        isDesktop ? 'p-6' : 'p-3'
      }`}
      onClick={(event) => {
        if (event.target === event.currentTarget && !saving) {
          onClose();
        }
      }}
    >
      <div
        className={`flex w-full flex-col overflow-hidden rounded-xl border border-mq-gold/50 bg-mq-charcoal shadow-2xl ${
          isDesktop
            ? 'h-[min(620px,86dvh)] max-w-4xl'
            : 'max-h-[92dvh] max-w-md'
        }`}
      >
        <header className="flex shrink-0 items-center justify-between border-b border-mq-border bg-mq-black px-5 py-3.5">
          <div>
            <p className="text-[11px] font-semibold text-mq-gold">
              Clientes · Cadastro Rápido
            </p>
            <h2 className="font-display text-lg font-semibold text-mq-white">
              Pré-cadastro
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar pré-cadastro"
            className="flex h-9 w-9 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted hover:border-mq-gold/60 hover:text-mq-white"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </header>

        {isDesktop ? (
          <div className="grid min-h-0 flex-1 grid-cols-12 overflow-hidden">
            {/* Coluna esquerda: Formulário de Pré-cadastro */}
            <div className="mq-scroll-isolated col-span-5 border-r border-mq-border p-5">
              <p className="mb-3 text-xs font-semibold text-mq-white">
                Cadastrar nova cliente
              </p>
              {formElement}
            </div>

            {/* Coluna direita: Lista pesquisável de pré-cadastros aguardando ativação */}
            <div className="col-span-7 flex min-h-0 flex-col overflow-hidden p-5">
              <div className="mb-3 flex shrink-0 items-center justify-between gap-2">
                <p className="text-xs font-semibold text-mq-white">
                  Aguardando ativação ({pendingCount})
                </p>
                <span className="font-mono text-[11px] text-mq-muted tabular-nums">
                  Total: {preRegisteredClients.length}
                </span>
              </div>

              {preRegisteredClients.length > 0 && (
                <div className="relative mb-3 shrink-0">
                  <Search
                    size={13}
                    className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-mq-muted"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    data-testid="prereg-search-input"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Buscar por nome, telefone ou canal..."
                    className="h-9 w-full rounded-lg border border-mq-border bg-mq-black pr-3 pl-9 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                  />
                </div>
              )}

              <div className="mq-scroll-isolated min-h-0 flex-1 pr-1">
                {listItemsElement}
              </div>
            </div>
          </div>
        ) : (
          <div className="mq-scroll-isolated min-h-0 flex-1 space-y-4 p-4">
            {formElement}

            <div className="border-t border-mq-border pt-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <p className="text-[11px] font-semibold text-mq-muted">
                  Aguardando ativação ({pendingCount})
                </p>
              </div>

              {preRegisteredClients.length > 0 && (
                <div className="relative mb-2.5">
                  <Search
                    size={13}
                    className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-mq-muted"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    data-testid="prereg-search-input"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Buscar por nome, telefone ou canal..."
                    className="h-9 w-full rounded-lg border border-mq-border bg-mq-black pr-3 pl-8 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                  />
                </div>
              )}

              {listItemsElement}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
