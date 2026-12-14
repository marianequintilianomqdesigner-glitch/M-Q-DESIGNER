import { roundMoney } from './crmFinance.ts';

export type StockStatus = 'critical' | 'low' | 'ok';

export type InventoryMovementType = 'in' | 'out' | 'adjustment';

export interface InventoryItemRecord {
  readonly id: string;
  readonly name: string;
  readonly category: string;
  readonly sku: string;
  readonly unit: string;
  readonly quantity: number;
  readonly minQuantity: number;
  readonly unitCost: number;
  readonly supplier: string;
  readonly updatedAt: string;
}

export interface InventoryMovementRecord {
  readonly id: string;
  readonly itemId: string;
  readonly itemName: string;
  readonly type: InventoryMovementType;
  readonly delta: number;
  readonly previousQuantity: number;
  readonly newQuantity: number;
  readonly reason: string;
  readonly actorName: string;
  readonly createdAt: string;
}

export interface InventorySummary {
  readonly totalItems: number;
  readonly totalUnits: number;
  readonly criticalCount: number;
  readonly lowCount: number;
  readonly okCount: number;
  readonly totalStockValue: number;
}

export const STOCK_STATUS_LABELS: Record<StockStatus, string> = {
  critical: 'Estoque crítico',
  low: 'Atenção',
  ok: 'Normal',
};

export function getStockStatus(
  quantity: number,
  minQuantity: number,
): StockStatus {
  const safeQty = Math.max(0, Math.floor(Number(quantity) || 0));
  const safeMin = Math.max(0, Math.floor(Number(minQuantity) || 0));
  if (safeQty <= safeMin) {
    return 'critical';
  }
  const lowThreshold = Math.max(safeMin + 1, Math.ceil(safeMin * 1.5));
  if (safeQty <= lowThreshold) {
    return 'low';
  }
  return 'ok';
}

export function applyStockAdjustment(
  item: InventoryItemRecord,
  requestedDelta: number,
  options: {
    readonly reason?: string;
    readonly actorName?: string;
    readonly movementId?: string;
    readonly nowIso?: string;
  } = {},
): {
  readonly changed: boolean;
  readonly updatedItem: InventoryItemRecord;
  readonly movement: InventoryMovementRecord | null;
} {
  const deltaInt = Math.trunc(Number(requestedDelta) || 0);
  if (deltaInt === 0) {
    return { changed: false, updatedItem: item, movement: null };
  }

  const previousQuantity = Math.max(0, Math.floor(Number(item.quantity) || 0));
  const newQuantity = Math.max(0, previousQuantity + deltaInt);
  const effectiveDelta = newQuantity - previousQuantity;

  if (effectiveDelta === 0) {
    return { changed: false, updatedItem: item, movement: null };
  }

  const nowIso = options.nowIso ?? new Date().toISOString();
  const type: InventoryMovementType = effectiveDelta > 0 ? 'in' : 'out';
  const defaultReason =
    effectiveDelta > 0
      ? 'Reposição rápida de estoque'
      : 'Consumo em atendimento';

  const updatedItem: InventoryItemRecord = {
    ...item,
    quantity: newQuantity,
    updatedAt: nowIso,
  };

  const movement: InventoryMovementRecord = {
    id:
      options.movementId ??
      `mov-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    itemId: item.id,
    itemName: item.name,
    type,
    delta: effectiveDelta,
    previousQuantity,
    newQuantity,
    reason: (options.reason ?? '').trim() || defaultReason,
    actorName: (options.actorName ?? '').trim() || 'Equipe do Estúdio',
    createdAt: nowIso,
  };

  return { changed: true, updatedItem, movement };
}

export function computeInventorySummary(
  items: readonly InventoryItemRecord[],
): InventorySummary {
  let totalUnits = 0;
  let criticalCount = 0;
  let lowCount = 0;
  let okCount = 0;
  let totalStockValue = 0;

  for (const item of items) {
    const qty = Math.max(0, Math.floor(Number(item.quantity) || 0));
    const cost = Math.max(0, Number(item.unitCost) || 0);
    totalUnits += qty;
    totalStockValue = roundMoney(totalStockValue + qty * cost);

    const status = getStockStatus(qty, item.minQuantity);
    if (status === 'critical') criticalCount += 1;
    else if (status === 'low') lowCount += 1;
    else okCount += 1;
  }

  return {
    totalItems: items.length,
    totalUnits,
    criticalCount,
    lowCount,
    okCount,
    totalStockValue,
  };
}

export function sortInventoryItemsCriticalFirst(
  items: readonly InventoryItemRecord[],
): InventoryItemRecord[] {
  const weight: Record<StockStatus, number> = {
    critical: 0,
    low: 1,
    ok: 2,
  };

  return [...items].sort((a, b) => {
    const statusDiff =
      weight[getStockStatus(a.quantity, a.minQuantity)] -
      weight[getStockStatus(b.quantity, b.minQuantity)];
    if (statusDiff !== 0) return statusDiff;
    return a.name.localeCompare(b.name, 'pt-BR');
  });
}

export function validateNewInventoryItem(input: {
  readonly name: string;
  readonly category: string;
  readonly unit: string;
  readonly quantity: number;
  readonly minQuantity: number;
  readonly unitCost: number;
}): { readonly valid: boolean; readonly error?: string } {
  if (input.name.trim().length < 2) {
    return { valid: false, error: 'Informe o nome do produto (mínimo 2 caracteres).' };
  }
  if (input.category.trim().length < 2) {
    return { valid: false, error: 'Informe a categoria do item.' };
  }
  if (input.unit.trim().length < 1) {
    return { valid: false, error: 'Informe a unidade (ex.: frasco, pacote, un).' };
  }
  if (!Number.isFinite(input.quantity) || input.quantity < 0) {
    return { valid: false, error: 'A quantidade inicial não pode ser negativa.' };
  }
  if (!Number.isFinite(input.minQuantity) || input.minQuantity < 0) {
    return { valid: false, error: 'O nível mínimo não pode ser negativo.' };
  }
  if (!Number.isFinite(input.unitCost) || input.unitCost < 0) {
    return { valid: false, error: 'O custo unitário não pode ser negativo.' };
  }
  return { valid: true };
}
