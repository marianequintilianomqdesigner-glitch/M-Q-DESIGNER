import { useEffect, useState, type FormEvent } from 'react';
import { AlertCircle, X } from 'lucide-react';
import {
  ALL_SERVICE_PERIODS,
  PERIOD_LABELS,
  validateServiceDraft,
  type CatalogServiceItem,
  type ServiceCategoryItem,
  type ServiceDraftInput,
  type ServiceMediaItem,
  type ServicePeriod,
} from '../../utils/catalog';
import type { PreparedMediaPayload } from '../../utils/imageCompression';
import {
  parseLocalizedNumber,
  sanitizeDecimalInput,
  sanitizeIntegerInput,
} from '../../utils/numericInput';
import { useAdaptiveDeviceShell } from '../../hooks/useAdaptiveDeviceShell';
import { useAutoDismiss } from '../../hooks/useAutoDismiss';
import { SmartMediaUploader, type QueuedMediaItem } from './SmartMediaUploader';

interface ServiceFormModalProps {
  readonly isOpen: boolean;
  readonly categories: readonly ServiceCategoryItem[];
  readonly editingService: CatalogServiceItem | null;
  readonly saving: boolean;
  readonly uploadingMedia: boolean;
  readonly onClose: () => void;
  readonly onSave: (
    draft: ServiceDraftInput,
    queuedMedia: readonly QueuedMediaItem[],
  ) => Promise<void>;
  readonly onUploadImmediateMedia: (
    serviceId: string,
    payload: PreparedMediaPayload,
  ) => Promise<ServiceMediaItem>;
  readonly onDeleteExistingMedia: (
    serviceId: string,
    mediaId: string,
  ) => Promise<void>;
}

export function ServiceFormModal({
  isOpen,
  categories,
  editingService,
  saving,
  uploadingMedia,
  onClose,
  onSave,
  onUploadImmediateMedia,
  onDeleteExistingMedia,
}: ServiceFormModalProps) {
  const { shellMode } = useAdaptiveDeviceShell();
  const isDesktop = shellMode === 'desktop';
  const [name, setName] = useState<string>('');
  const [categoryId, setCategoryId] = useState<string>('');
  const [description, setDescription] = useState<string>('');
  const [priceText, setPriceText] = useState<string>('');
  const [durationText, setDurationText] = useState<string>('60');
  const [bufferText, setBufferText] = useState<string>('15');
  const [maintenanceDaysText, setMaintenanceDaysText] = useState<string>('');
  const [allowedPeriods, setAllowedPeriods] = useState<ServicePeriod[]>([
    'morning',
    'afternoon',
    'night',
  ]);
  const [isPublished, setIsPublished] = useState<boolean>(true);
  const [isFeatured, setIsFeatured] = useState<boolean>(false);
  const [existingMedia, setExistingMedia] = useState<ServiceMediaItem[]>([]);
  const [queuedMedia, setQueuedMedia] = useState<QueuedMediaItem[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useAutoDismiss(errorMessage, () => setErrorMessage(null), 6000);

  useEffect(() => {
    if (!isOpen) return;

    setErrorMessage(null);
    setQueuedMedia([]);

    if (editingService) {
      setName(editingService.name);
      setCategoryId(editingService.categoryId ?? categories[0]?.id ?? '');
      setDescription(editingService.description);
      setPriceText(String(editingService.price).replace('.', ','));
      setDurationText(String(editingService.durationMinutes));
      setBufferText(String(editingService.bufferMinutes));
      setMaintenanceDaysText(
        editingService.maintenanceIntervalDays
          ? String(editingService.maintenanceIntervalDays)
          : '',
      );
      setAllowedPeriods([...editingService.allowedPeriods]);
      setIsPublished(editingService.isPublished);
      setIsFeatured(editingService.isFeatured);
      setExistingMedia([...editingService.media]);
    } else {
      setName('');
      setCategoryId(categories[0]?.id ?? '');
      setDescription('');
      setPriceText('');
      setDurationText('60');
      setBufferText('15');
      setMaintenanceDaysText('');
      setAllowedPeriods(['morning', 'afternoon', 'night']);
      setIsPublished(true);
      setIsFeatured(false);
      setExistingMedia([]);
    }
  }, [isOpen, editingService, categories]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !saving) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, saving, onClose]);

  if (!isOpen) return null;

  const togglePeriod = (period: ServicePeriod) => {
    setAllowedPeriods((prev) =>
      prev.includes(period)
        ? prev.filter((item) => item !== period)
        : ALL_SERVICE_PERIODS.filter(
            (item) => item === period || prev.includes(item),
          ),
    );
  };

  const handlePreparedMedia = async (payload: PreparedMediaPayload) => {
    if (editingService) {
      const created = await onUploadImmediateMedia(editingService.id, payload);
      setExistingMedia((prev) => [...prev, created]);
      return;
    }

    const tempId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    setQueuedMedia((prev) => [...prev, { tempId, payload }]);
  };

  const handleRemoveExistingMedia = async (mediaId: string) => {
    if (!editingService) return;
    await onDeleteExistingMedia(editingService.id, mediaId);
    setExistingMedia((prev) => prev.filter((item) => item.id !== mediaId));
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMessage(null);

    const parsedPrice = parseLocalizedNumber(priceText);
    const parsedDuration = Math.round(parseLocalizedNumber(durationText));
    const parsedBuffer = Math.round(parseLocalizedNumber(bufferText));
    const trimmedMaintenance = maintenanceDaysText.trim();
    const parsedMaintenance =
      trimmedMaintenance.length > 0
        ? Math.round(parseLocalizedNumber(trimmedMaintenance))
        : null;

    const draft: ServiceDraftInput = {
      name: name.trim(),
      categoryId,
      description: description.trim(),
      price: parsedPrice,
      durationMinutes: parsedDuration,
      bufferMinutes: parsedBuffer,
      allowedPeriods,
      isPublished,
      isFeatured,
      maintenanceIntervalDays: parsedMaintenance,
    };

    const check = validateServiceDraft(draft);
    if (!check.valid) {
      setErrorMessage(check.error ?? 'Verifique os campos obrigatórios.');
      return;
    }

    try {
      await onSave(draft, queuedMedia);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Falha ao salvar o serviço.',
      );
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="service-form-modal-title"
      className={`fixed inset-0 z-50 flex items-center justify-center bg-black/80 ${
        isDesktop ? 'p-6' : 'p-3'
      }`}
      onClick={(event) => {
        if (event.target === event.currentTarget && !saving) {
          onClose();
        }
      }}
    >
      <div
        className={`flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-xl border border-mq-gold/45 bg-mq-charcoal shadow-2xl ${
          isDesktop ? 'max-w-4xl' : 'max-w-lg'
        }`}
      >
        {/* Cabeçalho fixo */}
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-mq-border bg-mq-black px-5 py-4">
          <div>
            <p className="text-xs font-medium text-mq-gold">
              Gestão do Catálogo
            </p>
            <h2
              id="service-form-modal-title"
              className="font-display text-xl font-semibold text-mq-white"
            >
              {editingService ? 'Editar serviço' : 'Novo serviço'}
            </h2>
          </div>

          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            aria-label="Fechar formulário de serviço"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted transition-colors duration-150 hover:border-mq-gold/60 hover:text-mq-white"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </header>

        {/* Formulário com scroll interno isolado preservando cabeçalho e rodapé fixos */}
        <form
          onSubmit={(event) => {
            void handleSubmit(event);
          }}
          noValidate
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          <div className="mq-scroll-isolated min-h-0 flex-1 px-5 py-4">
            {errorMessage && (
              <div
                role="alert"
                className="mb-4 flex items-start gap-2 rounded-lg border border-red-400/50 bg-red-950/40 px-3 py-2.5 text-xs text-red-200"
              >
                <AlertCircle
                  size={15}
                  className="mt-0.5 shrink-0 text-red-300"
                  aria-hidden="true"
                />
                <span>{errorMessage}</span>
              </div>
            )}

            <div className={isDesktop ? 'grid grid-cols-12 gap-6' : 'space-y-4'}>
              {/* Coluna esquerda: Dados principais do serviço */}
              <div className={isDesktop ? 'col-span-7 space-y-4' : 'space-y-4'}>
                <div className={isDesktop ? 'grid grid-cols-2 gap-4' : 'space-y-3'}>
                  <div>
                    <label
                      htmlFor="admin-svc-name"
                      className="block text-xs font-medium text-mq-white"
                    >
                      Nome do serviço
                    </label>
                    <input
                      id="admin-svc-name"
                      type="text"
                      required
                      value={name}
                      onChange={(event) => setName(event.target.value)}
                      placeholder="Ex: Alongamento em Gel Moldado"
                      className="mt-1.5 h-11 w-full rounded-lg border border-mq-border bg-mq-black px-3.5 text-sm text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="admin-svc-category"
                      className="block text-xs font-medium text-mq-white"
                    >
                      Categoria
                    </label>
                    <select
                      id="admin-svc-category"
                      value={categoryId}
                      onChange={(event) => setCategoryId(event.target.value)}
                      className="mt-1.5 h-11 w-full rounded-lg border border-mq-border bg-mq-black px-3.5 text-sm text-mq-white focus:border-mq-gold focus:outline-none"
                    >
                      {categories.map((cat) => (
                        <option key={cat.id} value={cat.id}>
                          {cat.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="admin-svc-description"
                    className="block text-xs font-medium text-mq-white"
                  >
                    Resumo descritivo
                  </label>
                  <textarea
                    id="admin-svc-description"
                    rows={isDesktop ? 3 : 2}
                    value={description}
                    onChange={(event) => setDescription(event.target.value)}
                    placeholder="Descreva os diferenciais e o acabamento do atendimento..."
                    className="mt-1.5 w-full resize-none rounded-lg border border-mq-border bg-mq-black px-3.5 py-2.5 text-sm text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                  />
                </div>

                <div className={isDesktop ? 'grid grid-cols-3 gap-3' : 'grid grid-cols-2 gap-3'}>
                  <div>
                    <label
                      htmlFor="admin-svc-price"
                      className="block text-xs font-medium text-mq-white"
                    >
                      Preço (R$)
                    </label>
                    <input
                      id="admin-svc-price"
                      type="text"
                      inputMode="decimal"
                      required
                      value={priceText}
                      onChange={(event) =>
                        setPriceText(sanitizeDecimalInput(event.target.value))
                      }
                      placeholder="150,00"
                      className="mt-1.5 h-11 w-full rounded-lg border border-mq-border bg-mq-black px-3.5 font-mono text-sm text-mq-white tabular-nums placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="admin-svc-duration"
                      className="block text-xs font-medium text-mq-white"
                    >
                      Duração (min)
                    </label>
                    <input
                      id="admin-svc-duration"
                      type="text"
                      inputMode="numeric"
                      required
                      value={durationText}
                      onChange={(event) =>
                        setDurationText(sanitizeIntegerInput(event.target.value))
                      }
                      placeholder="60"
                      className="mt-1.5 h-11 w-full rounded-lg border border-mq-border bg-mq-black px-3.5 font-mono text-sm text-mq-white tabular-nums placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                    />
                  </div>

                  <div className={isDesktop ? '' : 'col-span-2'}>
                    <label
                      htmlFor="admin-svc-buffer"
                      className="block text-xs font-medium text-mq-white"
                    >
                      Tolerância / Buffer (min)
                    </label>
                    <input
                      id="admin-svc-buffer"
                      type="text"
                      inputMode="numeric"
                      required
                      value={bufferText}
                      onChange={(event) =>
                        setBufferText(sanitizeIntegerInput(event.target.value))
                      }
                      placeholder="0"
                      className="mt-1.5 h-11 w-full rounded-lg border border-mq-border bg-mq-black px-3.5 font-mono text-sm text-mq-white tabular-nums placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="admin-svc-maintenance-days"
                    className="block text-xs font-medium text-mq-white"
                  >
                    Intervalo de manutenção (dias)
                  </label>
                  <input
                    id="admin-svc-maintenance-days"
                    type="text"
                    inputMode="numeric"
                    value={maintenanceDaysText}
                    onChange={(event) =>
                      setMaintenanceDaysText(sanitizeIntegerInput(event.target.value))
                    }
                    placeholder="Ex.: 21 (opcional, de 5 a 90 dias)"
                    data-testid="admin-svc-maintenance-days"
                    className="mt-1.5 h-11 w-full rounded-lg border border-mq-border bg-mq-black px-3.5 font-mono text-sm text-mq-white tabular-nums placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                  />
                  <p className="mt-1 text-[11px] text-mq-muted">
                    Deixe vazio para não disparar lembrete automático de retorno via Gmail e Push.
                  </p>
                </div>

                <div>
                  <span className="block text-xs font-medium text-mq-white">
                    Períodos autorizados para agendamento
                  </span>
                  <div className="mt-1.5 grid grid-cols-3 gap-2.5">
                    {ALL_SERVICE_PERIODS.map((period) => {
                      const active = allowedPeriods.includes(period);
                      return (
                        <button
                          key={period}
                          type="button"
                          aria-pressed={active}
                          onClick={() => togglePeriod(period)}
                          className={`inline-flex min-h-[44px] items-center justify-center rounded-lg border text-xs font-semibold transition-colors duration-150 whitespace-nowrap ${
                            active
                              ? 'border-mq-gold bg-mq-gold text-mq-black'
                              : 'border-mq-border bg-mq-black text-mq-muted hover:border-mq-gold/50 hover:text-mq-white'
                          }`}
                        >
                          {PERIOD_LABELS[period]}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Coluna direita: Vitrine + Mídia */}
              <div
                className={
                  isDesktop
                    ? 'col-span-5 space-y-4 border-l border-mq-border pl-6'
                    : 'space-y-4 border-t border-mq-border pt-4'
                }
              >
                <div className="grid grid-cols-1 gap-2.5">
                  <label className="flex min-h-[44px] cursor-pointer items-center justify-between gap-3 rounded-lg border border-mq-border bg-mq-black px-3.5 py-2.5">
                    <span className="text-xs font-medium text-mq-white">
                      Publicado na vitrine
                    </span>
                    <input
                      type="checkbox"
                      checked={isPublished}
                      onChange={(event) => setIsPublished(event.target.checked)}
                      className="h-5 w-5 cursor-pointer accent-[#D4AF55]"
                    />
                  </label>

                  <label className="flex min-h-[44px] cursor-pointer items-center justify-between gap-3 rounded-lg border border-mq-border bg-mq-black px-3.5 py-2.5">
                    <span className="text-xs font-medium text-mq-white">
                      Destacar na vitrine
                    </span>
                    <input
                      type="checkbox"
                      checked={isFeatured}
                      onChange={(event) => setIsFeatured(event.target.checked)}
                      className="h-5 w-5 cursor-pointer accent-[#D4AF55]"
                    />
                  </label>
                </div>

                <div className="border-t border-mq-border pt-3.5">
                  <SmartMediaUploader
                    existingMedia={existingMedia}
                    queuedMedia={queuedMedia}
                    uploading={uploadingMedia}
                    onPreparedFile={handlePreparedMedia}
                    onRemoveExisting={handleRemoveExistingMedia}
                    onRemoveQueued={(tempId) =>
                      setQueuedMedia((prev) =>
                        prev.filter((item) => item.tempId !== tempId),
                      )
                    }
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Rodapé fixo sempre acessível */}
          <footer className="flex shrink-0 items-center justify-end gap-3 border-t border-mq-border bg-mq-black px-5 py-3.5">
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-mq-border px-4 text-xs font-medium text-mq-muted transition-colors duration-150 hover:text-mq-white whitespace-nowrap"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving || uploadingMedia}
              className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-mq-gold px-6 text-sm font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 disabled:opacity-60 whitespace-nowrap"
            >
              {saving
                ? 'Salvando...'
                : editingService
                  ? 'Salvar alterações'
                  : 'Cadastrar serviço'}
            </button>
          </footer>
        </form>
      </div>
    </div>
  );
}
