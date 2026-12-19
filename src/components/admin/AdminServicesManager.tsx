import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CatalogServicesSkeleton,
  SmartScreenGate,
} from '../ui/ScreenSkeleton';
import { MQ_REALTIME_DOMAIN_EVENT } from '../../hooks/useSmartRealtimeSync';
import { isCachedValueFresh } from '../../utils/queryCache';
import {
  AlertCircle,
  CheckCircle2,
  Image as ImageIcon,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useAdaptiveDeviceShell } from '../../hooks/useAdaptiveDeviceShell';
import { useAutoDismiss } from '../../hooks/useAutoDismiss';
import {
  createAdminService,
  deleteAdminService,
  deleteAdminServiceMedia,
  fetchAdminCatalog,
  peekCachedAdminCatalog,
  updateAdminService,
  updateAdminServiceVisibility,
  uploadAdminServiceMedia,
} from '../../services/catalogService';
import {
  filterAdminServices,
  formatDuration,
  formatPriceBRL,
  OFFICIAL_CATEGORIES,
  PERIOD_LABELS,
  resolveValidCarouselMedia,
  type CatalogServiceItem,
  type ServiceCategoryItem,
  type ServiceDraftInput,
  type ServiceMediaItem,
} from '../../utils/catalog';
import type { PreparedMediaPayload } from '../../utils/imageCompression';
import { ServiceFormModal } from './ServiceFormModal';
import type { QueuedMediaItem } from './SmartMediaUploader';

interface AdminServicesManagerProps {
  readonly sessionToken: string | null;
}

export function AdminServicesManager({
  sessionToken,
}: AdminServicesManagerProps) {
  const { shellMode } = useAdaptiveDeviceShell();
  const isDesktop = shellMode === 'desktop';
  const initialCached = useMemo(
    () => peekCachedAdminCatalog(sessionToken),
    [sessionToken],
  );

  const [categories, setCategories] = useState<ServiceCategoryItem[]>(
    () => initialCached?.categories ?? [...OFFICIAL_CATEGORIES],
  );
  const [services, setServices] = useState<CatalogServiceItem[]>(
    () => initialCached?.services ?? [],
  );
  const [loading, setLoading] = useState<boolean>(() => !initialCached);
  const [activeCategorySlug, setActiveCategorySlug] = useState<string>('todos');
  const [searchQuery, setSearchQuery] = useState<string>('');

  const [modalOpen, setModalOpen] = useState<boolean>(false);
  const [editingService, setEditingService] =
    useState<CatalogServiceItem | null>(null);
  const [saving, setSaving] = useState<boolean>(false);
  const [uploadingMedia, setUploadingMedia] = useState<boolean>(false);
  const [busyRowId, setBusyRowId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    readonly type: 'error' | 'success';
    readonly message: string;
  } | null>(null);

  useAutoDismiss(feedback, () => setFeedback(null));

  const loadCatalog = useCallback(
    async (options: { forceRefresh?: boolean; silent?: boolean } = {}) => {
      if (!options.silent) setLoading(true);
      try {
        const data = await fetchAdminCatalog(sessionToken, {
          forceRefresh: options.forceRefresh,
        });
        setCategories(data.categories);
        setServices(data.services);
      } catch (err) {
        setFeedback({
          type: 'error',
          message:
            err instanceof Error
              ? err.message
              : 'Falha ao carregar o catálogo administrativo.',
        });
      } finally {
        setLoading(false);
      }
    },
    [sessionToken],
  );

  const hasLoadedOnceRef = useRef<boolean>(Boolean(initialCached));

  useEffect(() => {
    if (!hasLoadedOnceRef.current || !isCachedValueFresh('catalog:admin')) {
      void loadCatalog({ silent: hasLoadedOnceRef.current }).then(() => {
        hasLoadedOnceRef.current = true;
      });
    }
    const onRealtimeDomain = (event: Event) => {
      const detail = (event as CustomEvent<{ keys?: string[] }>).detail;
      if (
        !detail?.keys ||
        detail.keys.some(
          (k) => k.startsWith('admin:services') || k.startsWith('catalog:'),
        )
      ) {
        void loadCatalog({ forceRefresh: true, silent: true });
      }
    };
    window.addEventListener(MQ_REALTIME_DOMAIN_EVENT, onRealtimeDomain);
    return () => {
      window.removeEventListener(MQ_REALTIME_DOMAIN_EVENT, onRealtimeDomain);
    };
  }, [loadCatalog]);

  const filteredServices = useMemo(
    () => filterAdminServices(services, activeCategorySlug, searchQuery),
    [services, activeCategorySlug, searchQuery],
  );

  const handleInstantToggle = async (
    service: CatalogServiceItem,
    field: 'isPublished' | 'isFeatured',
  ) => {
    const targetId = service.id;
    const previousValue = service[field];
    const nextValue = !previousValue;
    setBusyRowId(targetId);
    setFeedback(null);

    // Atualização otimista estritamente isolada ao service.id clicado
    setServices((prev) =>
      prev.map((item) =>
        item.id === targetId ? { ...item, [field]: nextValue } : item,
      ),
    );

    try {
      const updated = await updateAdminServiceVisibility(
        sessionToken,
        targetId,
        {
          [field]: nextValue,
        },
      );
      const confirmedValue =
        field === 'isFeatured' ? updated.isFeatured : updated.isPublished;
      setServices((prev) =>
        prev.map((item) =>
          item.id === targetId ? { ...item, [field]: confirmedValue } : item,
        ),
      );
    } catch (err) {
      // Rollback limpo apenas no serviço clicado caso o backend rejeite
      setServices((prev) =>
        prev.map((item) =>
          item.id === targetId ? { ...item, [field]: previousValue } : item,
        ),
      );
      setFeedback({
        type: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Não foi possível atualizar o status do serviço.',
      });
    } finally {
      setBusyRowId((current) => (current === targetId ? null : current));
    }
  };

  const handleSaveService = async (
    draft: ServiceDraftInput,
    queuedMedia: readonly QueuedMediaItem[],
  ) => {
    setSaving(true);
    setFeedback(null);

    try {
      if (editingService) {
        await updateAdminService(sessionToken, editingService.id, draft);
        setFeedback({
          type: 'success',
          message: `Serviço "${draft.name}" atualizado com sucesso.`,
        });
      } else {
        const created = await createAdminService(sessionToken, draft);
        if (queuedMedia.length > 0) {
          setUploadingMedia(true);
          try {
            for (const item of queuedMedia) {
              await uploadAdminServiceMedia(
                sessionToken,
                created.id,
                item.payload,
              );
            }
          } finally {
            setUploadingMedia(false);
          }
        }
        setFeedback({
          type: 'success',
          message: `Serviço "${draft.name}" cadastrado no catálogo.`,
        });
      }

      setModalOpen(false);
      setEditingService(null);
      await loadCatalog();
    } finally {
      setSaving(false);
    }
  };

  const handleUploadImmediateMedia = async (
    serviceId: string,
    payload: PreparedMediaPayload,
  ): Promise<ServiceMediaItem> => {
    setUploadingMedia(true);
    try {
      const inserted = await uploadAdminServiceMedia(
        sessionToken,
        serviceId,
        payload,
      );
      setServices((prev) =>
        prev.map((item) =>
          item.id === serviceId
            ? { ...item, media: [...item.media, inserted] }
            : item,
        ),
      );
      return inserted;
    } finally {
      setUploadingMedia(false);
    }
  };

  const handleDeleteExistingMedia = async (
    serviceId: string,
    mediaId: string,
  ): Promise<void> => {
    await deleteAdminServiceMedia(sessionToken, mediaId);
    setServices((prev) =>
      prev.map((item) =>
        item.id === serviceId
          ? {
              ...item,
              media: item.media.filter((media) => media.id !== mediaId),
            }
          : item,
      ),
    );
  };

  const handleDeleteService = async (service: CatalogServiceItem) => {
    setBusyRowId(service.id);
    setFeedback(null);
    try {
      await deleteAdminService(sessionToken, service.id);
      setServices((prev) => prev.filter((item) => item.id !== service.id));
      setFeedback({
        type: 'success',
        message: `Serviço "${service.name}" removido do catálogo.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Não foi possível remover o serviço.',
      });
    } finally {
      setBusyRowId(null);
    }
  };

  if (loading && !hasLoadedOnceRef.current && services.length === 0) {
    return (
      <SmartScreenGate
        isInitialLoading={true}
        skeleton={<CatalogServicesSkeleton />}
      >
        {null}
      </SmartScreenGate>
    );
  }

  return (
    <div
      data-testid="admin-services-manager"
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden p-3 sm:p-4 lg:gap-4 lg:p-5"
    >
      {/* Barra fixa superior: categorias, busca e criação rápida */}
      <div className="flex shrink-0 flex-col gap-2.5 rounded-xl border border-mq-border bg-mq-charcoal px-3.5 py-3 lg:px-4 lg:py-3.5">
        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-start justify-between gap-2">
            <div className="min-w-0">
              <h1 className="truncate font-display text-base font-semibold text-mq-white sm:text-lg lg:text-xl">
                Gestão de Serviços e Mídia
              </h1>
              <p className="mt-0.5 truncate text-xs text-mq-muted">
                Publique, destaque e atualize preços, períodos e galeria da vitrine.
              </p>
            </div>

            <button
              type="button"
              onClick={() => {
                void loadCatalog({ forceRefresh: true });
              }}
              disabled={loading}
              aria-label="Atualizar catálogo de serviços"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-muted transition-colors duration-150 hover:border-mq-gold/60 hover:text-mq-gold sm:hidden"
            >
              <RefreshCw
                size={14}
                className={loading ? 'animate-spin' : ''}
                aria-hidden="true"
              />
            </button>
          </div>

          <div className="flex shrink-0 items-center gap-2 sm:justify-end">
            <button
              type="button"
              onClick={() => {
                void loadCatalog({ forceRefresh: true });
              }}
              disabled={loading}
              aria-label="Atualizar catálogo de serviços"
              className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-muted transition-colors duration-150 hover:border-mq-gold/60 hover:text-mq-gold sm:inline-flex lg:h-10 lg:w-10"
            >
              <RefreshCw
                size={14}
                className={loading ? 'animate-spin' : ''}
                aria-hidden="true"
              />
            </button>

            <button
              type="button"
              onClick={() => {
                setEditingService(null);
                setModalOpen(true);
              }}
              className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-3.5 text-xs font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 whitespace-nowrap sm:w-auto sm:shrink-0 lg:h-10 lg:px-4"
            >
              <Plus size={14} aria-hidden="true" />
              <span>Novo serviço</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2 border-t border-mq-border/70 pt-2.5 lg:flex lg:items-center lg:justify-between">
          {isDesktop ? (
            <div
              role="tablist"
              aria-label="Filtrar serviços cadastrados por categoria"
              className="flex flex-wrap items-center gap-1.5"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeCategorySlug === 'todos'}
                onClick={() => setActiveCategorySlug('todos')}
                className={`inline-flex h-8 items-center rounded-lg border px-3 text-xs font-semibold transition-colors whitespace-nowrap ${
                  activeCategorySlug === 'todos'
                    ? 'border-mq-gold bg-mq-gold text-mq-black'
                    : 'border-mq-border bg-mq-black text-mq-muted hover:text-mq-white'
                }`}
              >
                Todos ({services.length})
              </button>
              {categories.map((cat) => {
                const slug = cat.slug.toLowerCase();
                const selected = activeCategorySlug === slug;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    onClick={() => setActiveCategorySlug(slug)}
                    className={`inline-flex h-8 items-center rounded-lg border px-3 text-xs font-semibold transition-colors whitespace-nowrap ${
                      selected
                        ? 'border-mq-gold bg-mq-gold text-mq-black'
                        : 'border-mq-border bg-mq-black text-mq-muted hover:text-mq-white'
                    }`}
                  >
                    {cat.name}
                  </button>
                );
              })}
            </div>
          ) : (
            <select
              aria-label="Filtrar serviços cadastrados por categoria"
              value={activeCategorySlug}
              onChange={(event) => setActiveCategorySlug(event.target.value)}
              className="h-9 min-w-0 rounded-lg border border-mq-border bg-mq-black px-2.5 text-xs font-medium text-mq-white focus:border-mq-gold focus:outline-none"
            >
              <option value="todos">Todos ({services.length})</option>
              {categories.map((cat) => (
                <option key={cat.id} value={cat.slug.toLowerCase()}>
                  {cat.name}
                </option>
              ))}
            </select>
          )}

          <div className="relative min-w-0 lg:w-64">
            <Search
              size={14}
              className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-mq-muted"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder="Buscar serviço..."
              aria-label="Buscar serviço pelo nome"
              className="h-9 w-full rounded-lg border border-mq-border bg-mq-black pr-2.5 pl-8 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
            />
          </div>
        </div>

        {feedback && (
          <div
            role="alert"
            className={`flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs ${
              feedback.type === 'error'
                ? 'border-red-400/50 bg-red-950/40 text-red-200'
                : 'border-mq-gold/50 bg-mq-gold/10 text-mq-white'
            }`}
          >
            {feedback.type === 'error' ? (
              <AlertCircle
                size={14}
                className="shrink-0 text-red-300"
                aria-hidden="true"
              />
            ) : (
              <CheckCircle2
                size={14}
                className="shrink-0 text-mq-gold"
                aria-hidden="true"
              />
            )}
            <span className="truncate">{feedback.message}</span>
          </div>
        )}
      </div>

      {/* Área principal com rolagem interna isolada — tabela desktop e cards mobile */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-mq-border bg-mq-charcoal">
        <div className="mq-scroll-isolated min-h-0 flex-1">
          {loading ? (
            <div className="flex h-full items-center justify-center">
              <p className="text-sm text-mq-muted">
                Carregando catálogo de serviços...
              </p>
            </div>
          ) : filteredServices.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center px-6 text-center">
              <p className="text-sm font-medium text-mq-white">
                Nenhum serviço encontrado nesta visualização.
              </p>
              <p className="mt-1 text-xs text-mq-muted">
                Clique em &ldquo;Novo serviço&rdquo; para cadastrar e publicar na vitrine.
              </p>
            </div>
          ) : isDesktop ? (
            <table className="w-full border-collapse text-left text-xs">
              <thead className="sticky top-0 z-10 border-b border-mq-border bg-mq-black text-[11px] font-semibold text-mq-muted">
                <tr>
                  <th className="px-4 py-2.5">Serviço</th>
                  <th className="px-4 py-2.5">Preço</th>
                  <th className="px-4 py-2.5">Duração / Buffer</th>
                  <th className="px-4 py-2.5">Períodos</th>
                  <th className="px-4 py-2.5 text-center">Publicar</th>
                  <th className="px-4 py-2.5 text-center">Destacar</th>
                  <th className="px-4 py-2.5 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-mq-border">
                {filteredServices.map((service) => {
                  const cover = resolveValidCarouselMedia(service.media, {
                    allowVideo: false,
                  })[0];
                  const isBusy = busyRowId === service.id;

                    return (
                      <tr
                        key={service.id}
                        className="transition-colors hover:bg-mq-black/35"
                      >
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-3">
                            <div className="flex h-11 w-14 shrink-0 items-center justify-center overflow-hidden rounded-md border border-mq-border bg-mq-black">
                              {cover ? (
                                <img
                                  src={cover.mediaUrl}
                                  alt={service.name}
                                  referrerPolicy="no-referrer"
                                  className="h-full w-full object-cover"
                                />
                              ) : (
                                <ImageIcon
                                  size={14}
                                  className="text-mq-muted"
                                  aria-hidden="true"
                                />
                              )}
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <p className="truncate text-sm font-semibold text-mq-white">
                                  {service.name}
                                </p>
                                {service.isFeatured && (
                                  <span
                                    data-testid={`service-featured-badge-${service.id}`}
                                    className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#D4AF55]/55 bg-[#D4AF55]/15 px-1.5 py-0.5 text-[10px] font-semibold text-[#D4AF55]"
                                  >
                                    <Sparkles size={10} aria-hidden="true" />
                                    <span>Em Destaque</span>
                                  </span>
                                )}
                              </div>
                              <p className="mt-0.5 text-[11px] text-mq-muted">
                                {service.categoryName} · {service.media.length}{' '}
                                {service.media.length === 1 ? 'mídia' : 'mídias'}
                                {service.maintenanceIntervalDays
                                  ? ` · Manutenção: ${service.maintenanceIntervalDays}d`
                                  : ''}
                              </p>
                            </div>
                          </div>
                        </td>

                        <td className="px-4 py-3 font-mono text-sm font-semibold text-mq-gold tabular-nums whitespace-nowrap">
                          {formatPriceBRL(service.price)}
                        </td>

                        <td className="px-4 py-3 font-mono text-mq-white tabular-nums whitespace-nowrap">
                          {formatDuration(service.durationMinutes)}
                          <span className="text-mq-muted">
                            {' '}
                            +{service.bufferMinutes}m
                          </span>
                        </td>

                        <td className="px-4 py-3 text-mq-muted whitespace-nowrap">
                          {service.allowedPeriods
                            .map((period) => PERIOD_LABELS[period])
                            .join(' · ')}
                        </td>

                        <td className="px-4 py-3 text-center">
                          <button
                            type="button"
                            role="switch"
                            aria-checked={service.isPublished}
                            aria-label={`Publicar ou ocultar ${service.name}`}
                            disabled={isBusy}
                            onClick={() => {
                              void handleInstantToggle(service, 'isPublished');
                            }}
                            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors duration-150 disabled:opacity-50 ${
                              service.isPublished
                                ? 'border-mq-gold bg-mq-gold'
                                : 'border-mq-border bg-mq-black'
                            }`}
                          >
                            <span
                              className={`inline-block h-4 w-4 rounded-full transition-transform duration-150 ${
                                service.isPublished
                                  ? 'translate-x-5 bg-mq-black'
                                  : 'translate-x-1 bg-mq-muted'
                              }`}
                            />
                          </button>
                        </td>

                        <td className="px-4 py-3 text-center">
                          <button
                            type="button"
                            role="switch"
                            aria-checked={service.isFeatured}
                            aria-label={`Destacar na vitrine ${service.name}`}
                            disabled={isBusy}
                            onClick={() => {
                              void handleInstantToggle(service, 'isFeatured');
                            }}
                            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors duration-150 disabled:opacity-50 ${
                              service.isFeatured
                                ? 'border-mq-gold bg-mq-gold'
                                : 'border-mq-border bg-mq-black'
                            }`}
                          >
                            <span
                              className={`inline-block h-4 w-4 rounded-full transition-transform duration-150 ${
                                service.isFeatured
                                  ? 'translate-x-5 bg-mq-black'
                                  : 'translate-x-1 bg-mq-muted'
                              }`}
                            />
                          </button>
                        </td>

                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingService(service);
                                setModalOpen(true);
                              }}
                              aria-label={`Editar ${service.name}`}
                              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-white transition-colors hover:border-mq-gold hover:text-mq-gold"
                            >
                              <Pencil size={14} aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => {
                                void handleDeleteService(service);
                              }}
                              aria-label={`Excluir ${service.name}`}
                              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-red-400/35 bg-mq-black text-red-300 transition-colors hover:bg-red-950/60 disabled:opacity-50"
                            >
                              <Trash2 size={14} aria-hidden="true" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          ) : (
            <div className="divide-y divide-mq-border">
              {filteredServices.map((service) => {
                const isBusy = busyRowId === service.id;
                return (
                  <div
                    key={service.id}
                    className="flex flex-col justify-between gap-2 px-3.5 py-3"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate text-[11px] font-medium text-mq-gold">
                          {service.categoryName} · {formatDuration(service.durationMinutes)} (+{service.bufferMinutes}m)
                          {service.maintenanceIntervalDays
                            ? ` · Retorno ${service.maintenanceIntervalDays}d`
                            : ''}
                        </p>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <h3 className="truncate text-sm font-semibold text-mq-white">
                            {service.name}
                          </h3>
                          {service.isFeatured && (
                            <span
                              data-testid={`service-featured-badge-${service.id}`}
                              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#D4AF55]/55 bg-[#D4AF55]/15 px-1.5 py-0.5 text-[10px] font-semibold text-[#D4AF55]"
                            >
                              <Sparkles size={9} aria-hidden="true" />
                              <span>Em Destaque</span>
                            </span>
                          )}
                        </div>
                      </div>
                      <span className="shrink-0 font-mono text-sm font-semibold text-mq-gold tabular-nums whitespace-nowrap">
                        {formatPriceBRL(service.price)}
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-3 text-xs">
                        <label
                          htmlFor={`mobile-publish-${service.id}`}
                          className="inline-flex cursor-pointer items-center gap-1.5 text-mq-white/90"
                        >
                          <input
                            id={`mobile-publish-${service.id}`}
                            type="checkbox"
                            checked={service.isPublished}
                            disabled={isBusy}
                            onChange={() => {
                              void handleInstantToggle(service, 'isPublished');
                            }}
                            className="h-4 w-4 accent-[#D4AF55]"
                          />
                          <span>Publicado</span>
                        </label>
                        <label
                          htmlFor={`mobile-feature-${service.id}`}
                          className="inline-flex cursor-pointer items-center gap-1.5 text-mq-white/90"
                        >
                          <input
                            id={`mobile-feature-${service.id}`}
                            type="checkbox"
                            checked={service.isFeatured}
                            disabled={isBusy}
                            onChange={() => {
                              void handleInstantToggle(service, 'isFeatured');
                            }}
                            className="h-4 w-4 accent-[#D4AF55]"
                          />
                          <span>Destaque</span>
                        </label>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingService(service);
                            setModalOpen(true);
                          }}
                          className="inline-flex h-8 items-center gap-1 rounded-lg border border-mq-border bg-mq-black px-2.5 text-[11px] font-medium text-mq-white"
                        >
                          <Pencil size={12} aria-hidden="true" />
                          <span>Editar</span>
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => {
                            void handleDeleteService(service);
                          }}
                          aria-label={`Excluir ${service.name}`}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-red-400/35 bg-mq-black text-red-300"
                        >
                          <Trash2 size={13} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <ServiceFormModal
        isOpen={modalOpen}
        categories={categories}
        editingService={editingService}
        saving={saving}
        uploadingMedia={uploadingMedia}
        onClose={() => {
          if (!saving) {
            setModalOpen(false);
            setEditingService(null);
          }
        }}
        onSave={handleSaveService}
        onUploadImmediateMedia={handleUploadImmediateMedia}
        onDeleteExistingMedia={handleDeleteExistingMedia}
      />
    </div>
  );
}
