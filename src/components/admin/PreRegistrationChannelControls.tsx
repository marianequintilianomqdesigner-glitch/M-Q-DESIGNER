import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Check,
  Instagram,
  Loader2,
  MessageCircle,
  Pencil,
  Search,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import {
  checkAdminPreregistrationPhoneRestriction,
  countPreRegisteredClientActiveFutureAppointments,
  createAdminPreRegisteredClient,
  deleteAdminPreRegisteredClient,
  fetchAdminPreRegisteredClients,
  PreregistrationPhoneRestrictionError,
  updateAdminPreRegisteredClient,
  type PreregistrationPhoneRestrictionInfo,
} from '../../services/appointmentsService';
import { unblockClientAccount } from '../../services/moderationService';
import type {
  PreRegisteredClientRecord,
  PreRegistrationContactChannel,
} from '../../utils/scheduling';
import { useAdaptiveDeviceShell } from '../../hooks/useAdaptiveDeviceShell';
import { useAutoDismiss } from '../../hooks/useAutoDismiss';
import { toast } from '../../utils/toastBus';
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
 * badge de canal, edição inline e cancelamento preservador antes da ativação da conta.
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
  const [bannedWarning, setBannedWarning] =
    useState<PreregistrationPhoneRestrictionInfo | null>(null);
  const [blockedWarning, setBlockedWarning] =
    useState<PreregistrationPhoneRestrictionInfo | null>(null);
  const [unblocking, setUnblocking] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');

  useAutoDismiss(successMsg, () => setSuccessMsg(null));
  useAutoDismiss(errorMsg, () => setErrorMsg(null), 6000);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState<string>('');
  const [editingChannel, setEditingChannel] =
    useState<PreRegistrationContactChannel>('whatsapp');
  const [editingPhone, setEditingPhone] = useState<string>('');
  const [deleteTarget, setDeleteTarget] =
    useState<PreRegisteredClientRecord | null>(null);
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
        `${item.firstName} ${item.preClientCode ?? ''} ${item.phone ?? ''} ${item.contactChannel}`.toLowerCase();
      return hay.includes(q);
    });
  }, [preRegisteredClients, searchQuery]);

  if (!open) return null;

  const pendingCount = preRegisteredClients.filter(
    (p) => (p.status ?? 'pending') === 'pending' && !p.claimedUserId,
  ).length;

  const performCreate = async (allowBannedPhoneOverride: boolean) => {
    const cleanName = firstName.trim();
    setSaving(true);
    setErrorMsg(null);
    setBannedWarning(null);
    setBlockedWarning(null);
    try {
      const created = await createAdminPreRegisteredClient(sessionToken, {
        firstName: cleanName,
        contactChannel: channel,
        phone: channel === 'whatsapp' ? phone : null,
        allowBannedPhoneOverride,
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
      const channelLabel =
        created.contactChannel === 'instagram' ? 'Instagram' : 'WhatsApp';
      const msg = created.preClientCode
        ? `Pré-cadastro ${created.preClientCode} de ${created.firstName} (${channelLabel}) salvo com sucesso.`
        : `Pré-cadastro de ${created.firstName} (${channelLabel}) salvo com sucesso.`;
      setFirstName('');
      setPhone('');
      setSuccessMsg(msg);
      onChanged(deduped, msg);
    } catch (err) {
      if (err instanceof PreregistrationPhoneRestrictionError) {
        if (err.code === 'PHONE_BLOCKED' && err.restriction) {
          setBlockedWarning(err.restriction);
          setErrorMsg(null);
          return;
        }
        if (err.code === 'PHONE_BANNED_REQUIRES_CONFIRMATION') {
          setBannedWarning(err.restriction);
          setErrorMsg(null);
          return;
        }
      }
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Não foi possível salvar o pré-cadastro.',
      );
    } finally {
      setSaving(false);
    }
  };

  const handleUnblockBlockedClient = async () => {
    const clientId = blockedWarning?.client_id;
    if (!clientId) return;
    setUnblocking(true);
    setErrorMsg(null);
    try {
      await unblockClientAccount(
        {
          clientId,
          adminNote: 'Desbloqueio direto pelo pré-cadastro (WhatsApp)',
        },
        sessionToken,
      );
      setBlockedWarning(null);
      setSuccessMsg(
        'Cliente desbloqueado com sucesso. Agora você já pode continuar.',
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Não foi possível desbloquear a conta.',
      );
    } finally {
      setUnblocking(false);
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMsg(null);
    setBannedWarning(null);
    setBlockedWarning(null);
    const cleanName = firstName.trim();
    if (cleanName.length < 2) {
      setErrorMsg('Informe o primeiro nome da cliente.');
      return;
    }
    if (channel === 'whatsapp' && !isValidPhone(phone)) {
      setErrorMsg('Informe um telefone/WhatsApp válido com DDD.');
      return;
    }

    // Pré-checagem do WhatsApp: bloqueado oferece desbloqueio direto;
    // banido pede confirmação explícita. A criação segura reconfere no servidor.
    if (channel === 'whatsapp') {
      setSaving(true);
      try {
        const restriction = await checkAdminPreregistrationPhoneRestriction(
          sessionToken,
          phone,
        );
        if (restriction.restriction_kind === 'blocked') {
          setBlockedWarning(restriction);
          setErrorMsg(null);
          return;
        }
        if (restriction.restriction_kind === 'banned') {
          setBannedWarning(restriction);
          return;
        }
      } catch {
        // A função já é tolerante a falha; a criação segura reconfere no servidor.
      } finally {
        setSaving(false);
      }
    }

    await performCreate(false);
  };

  const startInlineEdit = (pre: PreRegisteredClientRecord) => {
    if (pre.claimedUserId) return;
    setDeleteTarget(null);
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

  const handleDeletedPreClient = (deletedId: string) => {
    setDeleteTarget(null);
    if (editingId === deletedId) {
      setEditingId(null);
    }
    const nextList = preRegisteredClients.filter((item) => item.id !== deletedId);
    const msg = 'Cliente pré-cadastrado excluído com sucesso.';
    setSuccessMsg(msg);
    onChanged(nextList, msg);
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
      {blockedWarning && (
        <div
          role="alert"
          data-testid="prereg-blocked-warning"
          className="space-y-2 rounded-lg border border-amber-400/50 bg-amber-950/40 px-3 py-2.5 text-xs text-amber-100"
        >
          <p className="font-semibold">Telefone vinculado a conta bloqueada</p>
          <p>
            O número de telefone informado está vinculado a uma conta bloqueada.
            {typeof blockedWarning.client_name === 'string' &&
            blockedWarning.client_name.trim()
              ? ` Cliente: ${blockedWarning.client_name.trim()}.`
              : ''}
            {typeof blockedWarning.remaining_days === 'number' &&
            blockedWarning.remaining_days > 0
              ? ` Restam ${blockedWarning.remaining_days} dia(s) de bloqueio.`
              : ''}
          </p>
          {typeof blockedWarning.reason === 'string' &&
          blockedWarning.reason.trim() ? (
            <p>Motivo do bloqueio: {blockedWarning.reason.trim()}</p>
          ) : null}
          <p>
            Você pode desbloquear a cliente agora mesmo e continuar com este
            pré-cadastro.
          </p>
          <div className="flex gap-2 pt-0.5">
            <button
              type="button"
              data-testid="prereg-blocked-dismiss-btn"
              disabled={unblocking}
              onClick={() => setBlockedWarning(null)}
              className="rounded-md border border-mq-border bg-mq-black px-3 py-1.5 text-[11px] font-semibold text-mq-white hover:border-mq-gold disabled:opacity-50"
            >
              Cancelar
            </button>
            <button
              type="button"
              data-testid="prereg-blocked-unblock-btn"
              disabled={unblocking || !blockedWarning.client_id}
              onClick={() => {
                void handleUnblockBlockedClient();
              }}
              className="rounded-md bg-amber-500 px-3 py-1.5 text-[11px] font-bold text-black hover:opacity-90 disabled:opacity-50"
            >
              {unblocking ? 'Desbloqueando...' : 'Desbloquear cliente agora'}
            </button>
          </div>
        </div>
      )}
      {bannedWarning && (
        <div
          role="alert"
          data-testid="prereg-banned-warning"
          className="space-y-2 rounded-lg border border-red-400/50 bg-red-950/40 px-3 py-2.5 text-xs text-red-100"
        >
          <p className="font-semibold">Telefone vinculado a conta banida</p>
          <p>
            O número de telefone informado está vinculado a uma conta banida.
            {typeof bannedWarning.client_name === 'string' &&
            bannedWarning.client_name.trim()
              ? ` Cliente: ${bannedWarning.client_name.trim()}.`
              : ''}
          </p>
          <p>
            {typeof bannedWarning.warning_prompt === 'string' &&
            bannedWarning.warning_prompt.trim()
              ? bannedWarning.warning_prompt.trim()
              : 'Deseja realmente criar o pré-cadastro?'}
          </p>
          <div className="flex gap-2 pt-0.5">
            <button
              type="button"
              data-testid="prereg-banned-cancel-btn"
              disabled={saving}
              onClick={() => setBannedWarning(null)}
              className="rounded-md border border-mq-border bg-mq-black px-3 py-1.5 text-[11px] font-semibold text-mq-white hover:border-mq-gold disabled:opacity-50"
            >
              Cancelar
            </button>
            <button
              type="button"
              data-testid="prereg-banned-confirm-btn"
              disabled={saving}
              onClick={() => {
                void performCreate(true);
              }}
              className="rounded-md bg-red-500 px-3 py-1.5 text-[11px] font-bold text-white hover:opacity-90 disabled:opacity-50"
            >
              Sim, criar pré-cadastro mesmo assim
            </button>
          </div>
        </div>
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
            setBannedWarning(null);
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
                      {pre.preClientCode && (
                        <span
                          data-testid={`prereg-code-${pre.id}`}
                          className="shrink-0 rounded border border-mq-gold/40 bg-mq-black px-1.5 py-0.5 font-mono text-[10px] font-semibold text-mq-gold"
                        >
                          {pre.preClientCode}
                        </span>
                      )}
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
                          setDeleteTarget(pre);
                        }}
                        aria-label={`Excluir pré-cadastro de ${pre.firstName}`}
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
      <PreRegisteredDeleteConfirmModal
        target={deleteTarget}
        sessionToken={sessionToken}
        onClose={() => setDeleteTarget(null)}
        onDeleted={handleDeletedPreClient}
      />
    </div>
  );
}

export interface PreRegisteredDeleteConfirmModalProps {
  readonly target: PreRegisteredClientRecord | null;
  readonly sessionToken: string | null;
  readonly onClose: () => void;
  readonly onDeleted: (preClientId: string) => void;
}

/**
 * Confirma a exclusão administrativa via `admin_delete_pre_registered_client`.
 * O cadastro sai da lista ativa; snapshots escritos, histórico e caixa ficam preservados.
 */
export function PreRegisteredDeleteConfirmModal({
  target,
  sessionToken,
  onClose,
  onDeleted,
}: PreRegisteredDeleteConfirmModalProps) {
  const [reason, setReason] = useState<string>('');
  const [deleting, setDeleting] = useState<boolean>(false);
  const [checkingFuture, setCheckingFuture] = useState<boolean>(false);
  const [activeFutureCount, setActiveFutureCount] = useState<number>(0);

  useEffect(() => {
    if (!target) {
      setReason('');
      setActiveFutureCount(0);
      setCheckingFuture(false);
      return;
    }
    let cancelled = false;
    setCheckingFuture(true);
    void countPreRegisteredClientActiveFutureAppointments(
      sessionToken,
      target.id,
    )
      .then((count) => {
        if (!cancelled) setActiveFutureCount(count);
      })
      .catch(() => {
        if (!cancelled) setActiveFutureCount(0);
      })
      .finally(() => {
        if (!cancelled) setCheckingFuture(false);
      });

    return () => {
      cancelled = true;
    };
  }, [target, sessionToken]);

  if (!target) return null;

  const handleConfirm = async () => {
    if (deleting || checkingFuture) return;
    setDeleting(true);
    try {
      await deleteAdminPreRegisteredClient(sessionToken, target.id, {
        reason: reason.trim() || 'Pré-cadastro excluído pela administração',
        cancelFutureAppointments: true,
      });
      toast.success('Cliente pré-cadastrado excluído com sucesso.');
      onDeleted(target.id);
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : 'Não foi possível excluir o cliente pré-cadastrado.',
      );
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div
      data-testid="prereg-delete-confirm-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="prereg-delete-confirm-title"
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/85 p-3 sm:p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget && !deleting) {
          onClose();
        }
      }}
    >
      <div className="flex max-h-[90dvh] w-full max-w-md flex-col overflow-hidden rounded-xl border border-red-400/55 bg-mq-charcoal shadow-2xl">
        <header className="flex shrink-0 items-center justify-between gap-2 border-b border-mq-border bg-mq-black px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-red-400/45 bg-red-950/40 text-red-300">
              <Trash2 size={15} aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-red-300">
                Excluir Pré-cadastro
              </p>
              <h2
                id="prereg-delete-confirm-title"
                className="truncate font-display text-base font-semibold text-mq-white"
              >
                Confirmar exclusão
              </h2>
            </div>
          </div>
          <button
            type="button"
            disabled={deleting}
            onClick={onClose}
            aria-label="Fechar confirmação de exclusão"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted hover:text-mq-white disabled:opacity-50"
          >
            <X size={15} aria-hidden="true" />
          </button>
        </header>

        <div className="mq-scroll-isolated min-h-0 flex-1 space-y-3 p-4">
          <div className="rounded-lg border border-mq-border bg-mq-black p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-semibold text-mq-white">
                {target.firstName}
              </span>
              <ContactChannelBadge channel={target.contactChannel} />
            </div>
            <p className="mt-1 font-mono text-[11px] text-mq-muted">
              {target.contactChannel === 'instagram'
                ? 'Canal Instagram · sem telefone informado'
                : target.phone ?? 'Sem telefone'}
            </p>
          </div>

          <p className="text-xs leading-relaxed text-mq-muted">
            Se esta cliente já teve atendimentos concluídos, eles continuam
            salvos apenas como histórico escrito em Arquivos e no Caixa.
          </p>

          {checkingFuture ? (
            <div className="flex items-center gap-2 rounded-lg border border-mq-border bg-mq-black/70 px-3 py-2 text-[11px] text-mq-muted">
              <Loader2 size={13} className="animate-spin text-mq-gold" aria-hidden="true" />
              <span>Verificando agendamentos futuros ativos...</span>
            </div>
          ) : activeFutureCount > 0 ? (
            <div
              data-testid="prereg-delete-future-warning"
              className="flex items-start gap-2 rounded-lg border border-amber-400/50 bg-amber-950/35 px-3 py-2.5 text-xs text-amber-100"
            >
              <AlertTriangle
                size={15}
                className="mt-0.5 shrink-0 text-amber-300"
                aria-hidden="true"
              />
              <p className="leading-relaxed">
                Esta cliente possui{' '}
                <strong className="font-semibold text-amber-200">
                  {activeFutureCount} agendamento(s) futuro(s) ativo(s)
                </strong>
                . Ao confirmar, esses horários serão removidos da Gestão de
                Agendamentos e da Previsão de recebimento do Caixa; o histórico
                concluído será preservado.
              </p>
            </div>
          ) : null}

          <div>
            <label
              htmlFor="prereg-delete-reason"
              className="block text-[11px] font-medium text-mq-muted"
            >
              Motivo da exclusão (opcional)
            </label>
            <input
              id="prereg-delete-reason"
              data-testid="prereg-delete-reason-input"
              type="text"
              maxLength={240}
              disabled={deleting}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="Ex.: Desistência ou cadastro duplicado"
              className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none disabled:opacity-50"
            />
          </div>
        </div>

        <footer className="flex shrink-0 flex-col-reverse gap-2 border-t border-mq-border bg-mq-black/70 px-4 py-3 sm:flex-row sm:justify-end">
          <button
            type="button"
            disabled={deleting}
            onClick={onClose}
            className="min-h-[40px] w-full rounded-lg border border-mq-border bg-mq-black px-4 text-xs font-semibold text-mq-muted hover:text-mq-white disabled:opacity-50 sm:w-auto"
          >
            Cancelar
          </button>
          <button
            type="button"
            data-testid={`prereg-confirm-delete-${target.id}`}
            disabled={deleting || checkingFuture}
            onClick={() => {
              void handleConfirm();
            }}
            className="inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-lg bg-red-600 px-4 text-xs font-bold text-white hover:bg-red-500 disabled:opacity-55 sm:w-auto"
          >
            {deleting ? (
              <>
                <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                <span>Excluindo...</span>
              </>
            ) : (
              <>
                <Trash2 size={14} aria-hidden="true" />
                <span>Confirmar exclusão</span>
              </>
            )}
          </button>
        </footer>
      </div>
    </div>
  );
}
