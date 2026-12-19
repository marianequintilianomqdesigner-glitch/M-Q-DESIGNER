import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownCircle,
  ArrowUpCircle,
  FileText,
  History,
  Minus,
  Package,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { useAdaptiveDeviceShell } from '../../hooks/useAdaptiveDeviceShell';
import { useAutoDismiss } from '../../hooks/useAutoDismiss';
import { MQ_REALTIME_DOMAIN_EVENT } from '../../hooks/useSmartRealtimeSync';
import { triggerAdminInventoryAlertsRpc } from '../../services/clientExperienceService';
import {
  adjustInventoryItem,
  createInventoryItem,
  deleteInventoryItem,
  fetchInventory,
} from '../../services/inventoryService';
import { formatPriceBRL } from '../../utils/catalog';
import { buildInventoryPdfSpec } from '../../utils/pdfDocumentSpecs';
import { downloadStudioPdf } from '../../utils/pdfStudioEngine';
import {
  computeInventorySummary,
  getStockStatus,
  sortInventoryItemsCriticalFirst,
  STOCK_STATUS_LABELS,
  validateNewInventoryItem,
  type InventoryItemRecord,
  type InventoryMovementRecord,
} from '../../utils/inventoryLogic';
import {
  parseClampedInteger,
  parseLocalizedNumber,
  sanitizeDecimalInput,
  sanitizeIntegerInput,
} from '../../utils/numericInput';
import { getSmartCacheEntry, setSmartCache } from '../../store/smartDataCache';
import { TableListSkeleton } from '../ui/ScreenSkeleton';

const INVENTORY_CACHE_KEY = 'admin:inventory';
interface CachedInventoryState {
  readonly items: InventoryItemRecord[];
  readonly movements: InventoryMovementRecord[];
  readonly isLocalFallback: boolean;
}

interface AdminInventoryViewProps {
  readonly sessionToken?: string | null;
  readonly actorName?: string;
}

type InventoryTab = 'all' | 'critical' | 'movements';

function formatMovementTime(iso: string): string {
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'America/Manaus',
    }).format(new Date(iso));
  } catch {
    return iso.slice(0, 16);
  }
}

export function AdminInventoryView({
  sessionToken = null,
  actorName = 'Mariane Quintiliano',
}: AdminInventoryViewProps) {
  const { shellMode } = useAdaptiveDeviceShell();
  const isDesktop = shellMode === 'desktop';
  const initialCached = useMemo(
    () => getSmartCacheEntry<CachedInventoryState>(INVENTORY_CACHE_KEY),
    [],
  );
  const [items, setItems] = useState<InventoryItemRecord[]>(
    () => initialCached?.data.items ?? [],
  );
  const [movements, setMovements] = useState<InventoryMovementRecord[]>(
    () => initialCached?.data.movements ?? [],
  );
  const [isLocalFallback, setIsLocalFallback] = useState<boolean>(
    () => initialCached?.data.isLocalFallback ?? false,
  );
  const [loading, setLoading] = useState<boolean>(() => !initialCached);
  const [activeTab, setActiveTab] = useState<InventoryTab>('all');
  const [search, setSearch] = useState<string>('');
  const [busyItemId, setBusyItemId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    readonly type: 'success' | 'error';
    readonly message: string;
  } | null>(null);

  // Modal de novo item
  const [modalOpen, setModalOpen] = useState<boolean>(false);
  const [newName, setNewName] = useState<string>('');
  const [newCategory, setNewCategory] = useState<string>('Géis e Acrílicos');
  const [newSku, setNewSku] = useState<string>('');
  const [newUnit, setNewUnit] = useState<string>('frasco');
  const [newQuantity, setNewQuantity] = useState<string>('5');
  const [newMinQuantity, setNewMinQuantity] = useState<string>('2');
  const [newUnitCost, setNewUnitCost] = useState<string>('35,00');
  const [newSupplier, setNewSupplier] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [modalError, setModalError] = useState<string | null>(null);

  useAutoDismiss(feedback, () => setFeedback(null));
  useAutoDismiss(modalError, () => setModalError(null), 6000);

  const loadInventory = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await fetchInventory(sessionToken);
      setItems(res.items);
      setMovements(res.movements);
      setIsLocalFallback(res.isLocalFallback);
      setSmartCache<CachedInventoryState>(INVENTORY_CACHE_KEY, {
        items: res.items,
        movements: res.movements,
        isLocalFallback: res.isLocalFallback,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Não foi possível carregar o estoque.',
      });
    } finally {
      setLoading(false);
    }
  }, [sessionToken]);

  useEffect(() => {
    const cached = getSmartCacheEntry<CachedInventoryState>(INVENTORY_CACHE_KEY);
    if (cached && !cached.stale) {
      setLoading(false);
    } else {
      void loadInventory(Boolean(cached));
    }

    const onRealtimeDomain = (event: Event) => {
      const detail = (event as CustomEvent<{ keys?: string[] }>).detail;
      if (
        !detail?.keys ||
        detail.keys.some((k) => k.startsWith('admin:inventory'))
      ) {
        void loadInventory(true);
      }
    };
    window.addEventListener(MQ_REALTIME_DOMAIN_EVENT, onRealtimeDomain);
    return () => {
      window.removeEventListener(MQ_REALTIME_DOMAIN_EVENT, onRealtimeDomain);
    };
  }, [loadInventory]);

  const summary = useMemo(() => computeInventorySummary(items), [items]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    const sorted = sortInventoryItemsCriticalFirst(items);
    return sorted.filter((item) => {
      if (
        activeTab === 'critical' &&
        getStockStatus(item.quantity, item.minQuantity) !== 'critical'
      ) {
        return false;
      }
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q) ||
        item.sku.toLowerCase().includes(q) ||
        item.supplier.toLowerCase().includes(q)
      );
    });
  }, [items, activeTab, search]);

  const handleQuickAdjust = async (item: InventoryItemRecord, delta: number) => {
    setBusyItemId(item.id);
    setFeedback(null);
    try {
      const result = await adjustInventoryItem(
        {
          item,
          delta,
          actorName,
          isLocalFallback,
        },
        sessionToken,
      );
      if (result.changed) {
        setItems((prev) =>
          prev.map((row) => (row.id === item.id ? result.item : row)),
        );
        if (result.movement) {
          setMovements((prev) => [result.movement!, ...prev]);
        }
        if (result.item.quantity <= result.item.minQuantity) {
          void triggerAdminInventoryAlertsRpc();
        }
        setFeedback({
          type: 'success',
          message:
            result.item.quantity <= result.item.minQuantity
              ? `${item.name}: saldo em nível crítico (${result.item.quantity} ${item.unit}). Alerta acionado no Robô Gmail e Push.`
              : `${item.name}: ${delta > 0 ? `+${delta}` : delta} ${item.unit} (saldo atual: ${result.item.quantity}). Movimentação registrada.`,
        });
      }
    } catch (err) {
      setFeedback({
        type: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Falha ao atualizar quantidade.',
      });
    } finally {
      setBusyItemId(null);
    }
  };

  const handleCreateItem = async (event: React.FormEvent) => {
    event.preventDefault();
    setModalError(null);
    const qty = parseClampedInteger(newQuantity, { min: 0, max: 9999, fallback: 0 });
    const minQty = parseClampedInteger(newMinQuantity, { min: 0, max: 9999, fallback: 0 });
    const cost = Math.max(0, parseLocalizedNumber(newUnitCost, 0));

    const check = validateNewInventoryItem({
      name: newName,
      category: newCategory,
      unit: newUnit,
      quantity: qty,
      minQuantity: minQty,
      unitCost: cost,
    });
    if (!check.valid) {
      setModalError(check.error ?? 'Verifique os campos informados.');
      return;
    }

    setSubmitting(true);
    try {
      const created = await createInventoryItem(
        {
          name: newName,
          category: newCategory,
          sku: newSku,
          unit: newUnit,
          quantity: qty,
          minQuantity: minQty,
          unitCost: cost,
          supplier: newSupplier,
          isLocalFallback,
        },
        sessionToken,
      );
      setItems((prev) => [created.item, ...prev]);
      if (created.movement) {
        setMovements((prev) => [created.movement!, ...prev]);
      }
      setModalOpen(false);
      setNewName('');
      setNewSku('');
      setNewSupplier('');
      setNewQuantity('5');
      setNewMinQuantity('2');
      setNewUnitCost('35,00');
      if (created.item.quantity <= created.item.minQuantity) {
        void triggerAdminInventoryAlertsRpc();
      }
      setFeedback({
        type: 'success',
        message: `Produto "${created.item.name}" adicionado ao estoque.`,
      });
    } catch (err) {
      setModalError(
        err instanceof Error
          ? err.message
          : 'Não foi possível salvar o produto.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteItem = async (item: InventoryItemRecord) => {
    setBusyItemId(item.id);
    setConfirmDeleteId(null);
    try {
      await deleteInventoryItem(item.id, isLocalFallback, sessionToken);
      setItems((prev) => prev.filter((row) => row.id !== item.id));
      setFeedback({
        type: 'success',
        message: `Item "${item.name}" removido do estoque.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message:
          err instanceof Error ? err.message : 'Falha ao excluir produto.',
      });
    } finally {
      setBusyItemId(null);
    }
  };

  if (loading && items.length === 0 && movements.length === 0) {
    return <TableListSkeleton rows={6} />;
  }

  return (
    <div
      data-testid="admin-inventory-view"
      className="flex h-full min-h-0 w-full flex-col gap-3 overflow-hidden px-3 py-3 lg:px-6 lg:py-4"
    >
      {/* Cabeçalho compacto + indicadores */}
      <header className="flex shrink-0 flex-col gap-2.5 rounded-xl border border-mq-border bg-mq-charcoal px-4 py-3">
        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Package
                size={18}
                className="shrink-0 text-mq-gold"
                aria-hidden="true"
              />
              <h1 className="truncate font-display text-lg font-semibold text-mq-white lg:text-xl">
                Controle de Estoque
              </h1>
            </div>
            <p className="mt-0.5 truncate font-mono text-[11px] text-mq-muted tabular-nums">
              {summary.totalItems} produtos · {summary.totalUnits} unidades ·
              Valor estimado {formatPriceBRL(summary.totalStockValue)}
              {summary.criticalCount > 0 && (
                <span className="ml-2 font-semibold text-amber-300">
                  · {summary.criticalCount}{' '}
                  {summary.criticalCount === 1
                    ? 'item em nível crítico'
                    : 'itens em nível crítico'}
                </span>
              )}
            </p>
          </div>

          <div className="grid shrink-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-2 sm:flex sm:items-center">
            <button
              type="button"
              data-testid="inventory-export-pdf-btn"
              onClick={() => {
                const spec = buildInventoryPdfSpec(items, movements);
                const result = downloadStudioPdf(spec);
                setFeedback({
                  type: 'success',
                  message: `Relatório de estoque emitido em PDF (${result.filename}).`,
                });
              }}
              disabled={loading}
              className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-mq-gold/55 bg-mq-black px-3 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black disabled:opacity-50 whitespace-nowrap sm:h-10"
            >
              <FileText size={14} aria-hidden="true" />
              <span className="hidden sm:inline">Exportar PDF</span>
              <span className="sm:hidden">PDF</span>
            </button>

            <button
              type="button"
              data-testid="inventory-new-item-btn"
              onClick={() => {
                setModalError(null);
                setModalOpen(true);
              }}
              className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 whitespace-nowrap sm:h-10"
            >
              <Plus size={15} aria-hidden="true" />
              <span>Novo produto</span>
            </button>
          </div>
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div
            role="tablist"
            aria-label="Visualização do estoque"
            className="grid w-full grid-cols-3 gap-1 rounded-lg border border-mq-border bg-mq-black p-1 sm:inline-flex sm:w-auto"
          >
            <button
              type="button"
              role="tab"
              data-testid="inventory-tab-all"
              aria-selected={activeTab === 'all'}
              onClick={() => setActiveTab('all')}
              className={`min-h-[34px] rounded-md px-1.5 text-[11px] font-semibold transition-colors whitespace-nowrap sm:px-3 sm:text-xs ${
                activeTab === 'all'
                  ? 'bg-mq-gold text-mq-black'
                  : 'text-mq-muted hover:text-mq-white'
              }`}
            >
              Produtos ({items.length})
            </button>
            <button
              type="button"
              role="tab"
              data-testid="inventory-tab-critical"
              aria-selected={activeTab === 'critical'}
              onClick={() => setActiveTab('critical')}
              className={`inline-flex min-h-[34px] items-center justify-center gap-1 rounded-md px-1.5 text-[11px] font-semibold transition-colors whitespace-nowrap sm:px-3 sm:text-xs ${
                activeTab === 'critical'
                  ? 'bg-amber-400 text-mq-black'
                  : 'text-amber-300 hover:text-amber-200'
              }`}
            >
              <AlertTriangle size={12} aria-hidden="true" />
              <span>Críticos ({summary.criticalCount})</span>
            </button>
            <button
              type="button"
              role="tab"
              data-testid="inventory-tab-movements"
              aria-selected={activeTab === 'movements'}
              onClick={() => setActiveTab('movements')}
              className={`inline-flex min-h-[34px] items-center justify-center gap-1 rounded-md px-1.5 text-[11px] font-semibold transition-colors whitespace-nowrap sm:px-3 sm:text-xs ${
                activeTab === 'movements'
                  ? 'bg-mq-gold text-mq-black'
                  : 'text-mq-muted hover:text-mq-white'
              }`}
            >
              <History size={12} aria-hidden="true" />
              <span>Log ({movements.length})</span>
            </button>
          </div>

          {activeTab !== 'movements' && (
            <div className="relative w-full sm:max-w-[260px]">
              <Search
                size={14}
                className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-mq-muted"
                aria-hidden="true"
              />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar produto ou categoria..."
                className="h-9 w-full rounded-lg border border-mq-border bg-mq-black pr-3 pl-9 text-xs text-mq-white placeholder:text-mq-muted focus:border-mq-gold focus:outline-none"
              />
            </div>
          )}
        </div>

        {feedback && (
          <div
            role="status"
            data-testid="inventory-feedback"
            className={`rounded-lg border px-3 py-1.5 text-xs ${
              feedback.type === 'error'
                ? 'border-red-400/50 bg-red-950/40 text-red-200'
                : 'border-mq-gold/50 bg-mq-gold/10 text-mq-white'
            }`}
          >
            {feedback.message}
          </div>
        )}
      </header>

      {/* Conteúdo principal com rolagem isolada */}
      <div className="mq-scroll-isolated min-h-0 flex-1 pr-0.5">
        {loading ? (
          <div className="flex h-44 items-center justify-center text-xs text-mq-muted">
            Carregando inventário do estúdio...
          </div>
        ) : activeTab === 'movements' ? (
          <section
            aria-label="Histórico de movimentações de estoque"
            data-testid="inventory-movements-list"
            className="space-y-2 pb-2"
          >
            {movements.length === 0 ? (
              <div className="rounded-xl border border-mq-border bg-mq-charcoal px-6 py-10 text-center text-xs text-mq-muted">
                Nenhuma movimentação registrada ainda. Use os botões + e - nos
                produtos para registrar entradas e saídas automaticamente.
              </div>
            ) : (
              movements.map((mov) => (
                <div
                  key={mov.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-mq-border bg-mq-charcoal px-4 py-2.5"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    {mov.delta > 0 ? (
                      <ArrowUpCircle
                        size={18}
                        className="shrink-0 text-emerald-400"
                        aria-hidden="true"
                      />
                    ) : (
                      <ArrowDownCircle
                        size={18}
                        className="shrink-0 text-amber-300"
                        aria-hidden="true"
                      />
                    )}
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-mq-white">
                        {mov.itemName}
                      </p>
                      <p className="truncate text-[11px] text-mq-muted">
                        {mov.reason} · {mov.actorName} ·{' '}
                        {formatMovementTime(mov.createdAt)}
                      </p>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-3 font-mono text-xs tabular-nums">
                    <span
                      className={`font-bold ${
                        mov.delta > 0 ? 'text-emerald-400' : 'text-amber-300'
                      }`}
                    >
                      {mov.delta > 0 ? `+${mov.delta}` : mov.delta}
                    </span>
                    <span className="text-[11px] text-mq-muted">
                      {mov.previousQuantity} →{' '}
                      <strong className="text-mq-white">{mov.newQuantity}</strong>
                    </span>
                  </div>
                </div>
              ))
            )}
          </section>
        ) : filteredItems.length === 0 ? (
          <div className="rounded-xl border border-mq-border bg-mq-charcoal px-6 py-10 text-center text-xs text-mq-muted">
            Nenhum item encontrado com este filtro.
          </div>
        ) : (
          <section
            aria-label="Lista de produtos em estoque"
            data-testid="inventory-grid"
            className="grid grid-cols-1 gap-2.5 pb-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
          >
            {filteredItems.map((item) => {
              const status = getStockStatus(item.quantity, item.minQuantity);
              const isCritical = status === 'critical';
              const isBusy = busyItemId === item.id;

              return (
                <article
                  key={item.id}
                  data-testid={`inventory-card-${item.id}`}
                  data-stock-status={status}
                  className={`flex flex-col justify-between gap-3 rounded-xl border p-3.5 transition-colors ${
                    isCritical
                      ? 'border-amber-400/75 bg-amber-950/20'
                      : 'border-mq-border bg-mq-charcoal'
                  }`}
                >
                  <div className="space-y-1.5">
                    {isCritical && (
                      <div className="flex items-center gap-1.5 rounded-md border border-amber-400/50 bg-amber-400/15 px-2 py-1 text-[11px] font-semibold text-amber-200">
                        <AlertTriangle
                          size={13}
                          className="shrink-0 text-amber-300"
                          aria-hidden="true"
                        />
                        <span>{STOCK_STATUS_LABELS.critical} · Repor</span>
                      </div>
                    )}

                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h2 className="truncate text-sm font-semibold text-mq-white">
                          {item.name}
                        </h2>
                        <p className="truncate text-[11px] text-mq-muted">
                          {item.category}
                          {item.sku ? ` · ${item.sku}` : ''}
                        </p>
                      </div>

                      {confirmDeleteId === item.id ? (
                        <button
                          type="button"
                          onClick={() => {
                            void handleDeleteItem(item);
                          }}
                          className="shrink-0 rounded-md border border-red-400/60 bg-red-950/60 px-2 py-1 text-[10px] font-semibold text-red-200 hover:bg-red-900"
                        >
                          Confirmar
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(item.id)}
                          aria-label={`Remover ${item.name}`}
                          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-mq-muted transition-colors hover:bg-mq-black hover:text-red-300"
                        >
                          <Trash2 size={13} aria-hidden="true" />
                        </button>
                      )}
                    </div>

                    <div className="flex items-center justify-between text-[11px] text-mq-muted">
                      <span>
                        Mínimo:{' '}
                        <strong className="font-mono text-mq-white tabular-nums">
                          {item.minQuantity} {item.unit}
                        </strong>
                      </span>
                      <span className="font-mono text-mq-gold tabular-nums">
                        {formatPriceBRL(item.unitCost)}
                      </span>
                    </div>
                  </div>

                  {/* Controles rápidos (+ / -) com registro automático */}
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-mq-border bg-mq-black p-2">
                    <button
                      type="button"
                      data-testid={`inventory-dec-${item.id}`}
                      disabled={isBusy || item.quantity <= 0}
                      onClick={() => {
                        void handleQuickAdjust(item, -1);
                      }}
                      aria-label={`Reduzir 1 ${item.unit} de ${item.name}`}
                      className="flex h-10 w-10 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-white transition-colors hover:border-amber-400/60 hover:text-amber-300 disabled:opacity-35"
                    >
                      <Minus size={16} aria-hidden="true" />
                    </button>

                    <div className="text-center">
                      <p
                        data-testid={`inventory-qty-${item.id}`}
                        className={`font-mono text-xl font-bold leading-none tabular-nums ${
                          isCritical ? 'text-amber-300' : 'text-mq-white'
                        }`}
                      >
                        {item.quantity}
                      </p>
                      <p className="mt-0.5 text-[10px] text-mq-muted">
                        {item.unit}
                      </p>
                    </div>

                    <button
                      type="button"
                      data-testid={`inventory-inc-${item.id}`}
                      disabled={isBusy}
                      onClick={() => {
                        void handleQuickAdjust(item, 1);
                      }}
                      aria-label={`Adicionar 1 ${item.unit} de ${item.name}`}
                      className="flex h-10 w-10 items-center justify-center rounded-lg border border-mq-gold/55 bg-mq-gold/15 text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black disabled:opacity-35"
                    >
                      <Plus size={16} aria-hidden="true" />
                    </button>
                  </div>
                </article>
              );
            })}
          </section>
        )}
      </div>

      {/* Modal de Cadastro de Novo Produto (sem input type="number") */}
      {modalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Adicionar produto ao estoque"
          className={`fixed inset-0 z-50 flex items-center justify-center bg-black/80 ${
            isDesktop ? 'p-6' : 'p-3'
          }`}
          onClick={(e) => {
            if (e.target === e.currentTarget && !submitting) {
              setModalOpen(false);
            }
          }}
        >
          <div
            className={`flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-xl border border-mq-gold/55 bg-mq-charcoal shadow-2xl ${
              isDesktop ? 'max-w-2xl' : 'max-w-md'
            }`}
          >
            <header className="flex shrink-0 items-center justify-between border-b border-mq-border bg-mq-black px-5 py-3.5">
              <div>
                <p className="text-[11px] font-semibold text-mq-gold">
                  Controle de Estoque
                </p>
                <h2 className="font-display text-base font-semibold text-mq-white">
                  Novo Item de Estoque
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                aria-label="Fechar modal"
                className="flex h-9 w-9 items-center justify-center rounded-lg border border-mq-border text-mq-muted hover:text-mq-white"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </header>

            <form
              onSubmit={handleCreateItem}
              className={`mq-scroll-isolated space-y-3.5 ${isDesktop ? 'p-5' : 'p-4'}`}
            >
              {modalError && (
                <p
                  role="alert"
                  className="rounded-lg border border-red-400/50 bg-red-950/40 px-3 py-2 text-xs text-red-200"
                >
                  {modalError}
                </p>
              )}

              <div>
                <label className="mb-1 block text-xs font-medium text-mq-white">
                  Nome do produto
                </label>
                <input
                  type="text"
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Ex.: Gel Construtor Nude 15g"
                  className="h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block text-xs font-medium text-mq-white">
                    Categoria
                  </label>
                  <input
                    type="text"
                    required
                    value={newCategory}
                    onChange={(e) => setNewCategory(e.target.value)}
                    className="h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-mq-white">
                    Unidade
                  </label>
                  <input
                    type="text"
                    required
                    value={newUnit}
                    onChange={(e) => setNewUnit(e.target.value)}
                    placeholder="frasco, pacote, un"
                    className="h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                  />
                </div>
              </div>

              <div className={isDesktop ? 'grid grid-cols-3 gap-3' : 'grid grid-cols-2 gap-2.5'}>
                <div>
                  <label className="mb-1 block text-xs font-medium text-mq-white">
                    Qtd. inicial
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={newQuantity}
                    onChange={(e) =>
                      setNewQuantity(sanitizeIntegerInput(e.target.value))
                    }
                    className="h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-white tabular-nums focus:border-mq-gold focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-mq-white">
                    Nível crítico
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={newMinQuantity}
                    onChange={(e) =>
                      setNewMinQuantity(sanitizeIntegerInput(e.target.value))
                    }
                    className="h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-white tabular-nums focus:border-mq-gold focus:outline-none"
                  />
                </div>
                <div className={isDesktop ? '' : 'col-span-2'}>
                  <label className="mb-1 block text-xs font-medium text-mq-white">
                    Custo (R$)
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={newUnitCost}
                    onChange={(e) =>
                      setNewUnitCost(sanitizeDecimalInput(e.target.value))
                    }
                    className="h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-white tabular-nums focus:border-mq-gold focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block text-xs font-medium text-mq-white">
                    Código interno (opcional)
                  </label>
                  <input
                    type="text"
                    value={newSku}
                    onChange={(e) => setNewSku(e.target.value)}
                    placeholder="GL-020"
                    className="h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-mq-white">
                    Fornecedor (opcional)
                  </label>
                  <input
                    type="text"
                    value={newSupplier}
                    onChange={(e) => setNewSupplier(e.target.value)}
                    placeholder="Distribuidora"
                    className="h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="min-h-[40px] rounded-lg border border-mq-border px-4 text-xs font-semibold text-mq-muted hover:text-mq-white"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="min-h-[40px] rounded-lg bg-mq-gold px-5 text-xs font-semibold text-mq-black hover:opacity-90 disabled:opacity-50"
                >
                  {submitting ? 'Salvando...' : 'Salvar produto'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
