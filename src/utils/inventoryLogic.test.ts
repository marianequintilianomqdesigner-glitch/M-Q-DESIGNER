import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyStockAdjustment,
  computeInventorySummary,
  getStockStatus,
  sortInventoryItemsCriticalFirst,
  validateNewInventoryItem,
  type InventoryItemRecord,
} from './inventoryLogic.ts';

const sampleItem: InventoryItemRecord = {
  id: 'inv-1',
  name: 'Gel Base Estrutural',
  category: 'Géis e Acrílicos',
  sku: 'GEL-001',
  unit: 'frasco',
  quantity: 2,
  minQuantity: 3,
  unitCost: 48.5,
  supplier: 'Volia Distribuidora',
  updatedAt: '2026-12-09T10:00:00.000Z',
};

test('getStockStatus distinguishes critical, low, and ok levels accurately', () => {
  assert.equal(getStockStatus(0, 3), 'critical');
  assert.equal(getStockStatus(3, 3), 'critical');
  assert.equal(getStockStatus(4, 3), 'low');
  assert.equal(getStockStatus(8, 3), 'ok');
});

test('applyStockAdjustment updates quantity, logs movement, and prevents negative stock', () => {
  const inc = applyStockAdjustment(sampleItem, 2, {
    actorName: 'Mariane',
    nowIso: '2026-12-09T12:00:00.000Z',
  });
  assert.equal(inc.changed, true);
  assert.equal(inc.updatedItem.quantity, 4);
  assert.equal(inc.movement?.type, 'in');
  assert.equal(inc.movement?.delta, 2);
  assert.equal(inc.movement?.previousQuantity, 2);
  assert.equal(inc.movement?.newQuantity, 4);

  const zeroItem: InventoryItemRecord = { ...sampleItem, quantity: 0 };
  const blocked = applyStockAdjustment(zeroItem, -1);
  assert.equal(blocked.changed, false);
  assert.equal(blocked.updatedItem.quantity, 0);
  assert.equal(blocked.movement, null);
});

test('computeInventorySummary and sortInventoryItemsCriticalFirst prioritize critical items', () => {
  const items: InventoryItemRecord[] = [
    { ...sampleItem, id: 'ok-1', name: 'Top Coat Brilho', quantity: 10, minQuantity: 3, unitCost: 40 },
    sampleItem,
    { ...sampleItem, id: 'low-1', name: 'Primer Ácido', quantity: 4, minQuantity: 3, unitCost: 30 },
  ];

  const sorted = sortInventoryItemsCriticalFirst(items);
  assert.equal(sorted[0]?.id, 'inv-1');
  assert.equal(sorted[1]?.id, 'low-1');
  assert.equal(sorted[2]?.id, 'ok-1');

  const summary = computeInventorySummary(items);
  assert.equal(summary.totalItems, 3);
  assert.equal(summary.criticalCount, 1);
  assert.equal(summary.lowCount, 1);
  assert.equal(summary.okCount, 1);
  assert.equal(summary.totalUnits, 16);
  assert.equal(summary.totalStockValue, 617);
});

test('validateNewInventoryItem rejects invalid names and negative values', () => {
  assert.equal(
    validateNewInventoryItem({
      name: 'A',
      category: 'Insumos',
      unit: 'un',
      quantity: 2,
      minQuantity: 1,
      unitCost: 10,
    }).valid,
    false,
  );
  assert.equal(
    validateNewInventoryItem({
      name: 'Fibra de Vidro Seda',
      category: 'Alongamento',
      unit: 'pacote',
      quantity: 5,
      minQuantity: 2,
      unitCost: 32,
    }).valid,
    true,
  );
});
