import test from 'node:test';
import assert from 'node:assert/strict';
import { paginateItems } from './pagination';

test('paginateItems handles empty lists safely', () => {
  const result = paginateItems([], 1, 5);
  assert.deepEqual(result, {
    items: [],
    page: 1,
    totalPages: 1,
    totalItems: 0,
    startIndex: 0,
    endIndex: 0,
    hasPrev: false,
    hasNext: false,
  });
});

test('paginateItems slices pages accurately and clamps out-of-range page numbers', () => {
  const items = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];

  const p1 = paginateItems(items, 1, 3);
  assert.deepEqual(p1.items, ['a', 'b', 'c']);
  assert.equal(p1.page, 1);
  assert.equal(p1.totalPages, 3);
  assert.equal(p1.startIndex, 1);
  assert.equal(p1.endIndex, 3);
  assert.equal(p1.hasPrev, false);
  assert.equal(p1.hasNext, true);

  const p3 = paginateItems(items, 3, 3);
  assert.deepEqual(p3.items, ['g']);
  assert.equal(p3.page, 3);
  assert.equal(p3.startIndex, 7);
  assert.equal(p3.endIndex, 7);
  assert.equal(p3.hasPrev, true);
  assert.equal(p3.hasNext, false);

  // Page beyond totalPages clamps to last page
  const overflow = paginateItems(items, 99, 3);
  assert.equal(overflow.page, 3);
  assert.deepEqual(overflow.items, ['g']);

  // Zero or negative page clamps to 1
  const underflow = paginateItems(items, 0, 3);
  assert.equal(underflow.page, 1);
  assert.deepEqual(underflow.items, ['a', 'b', 'c']);
});
