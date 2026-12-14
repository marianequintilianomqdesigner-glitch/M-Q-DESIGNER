export interface PaginatedSlice<T> {
  readonly items: readonly T[];
  readonly page: number;
  readonly totalPages: number;
  readonly totalItems: number;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly hasPrev: boolean;
  readonly hasNext: boolean;
}

/**
 * Fatia qualquer coleção em páginas fixas para telas 100dvh sem barra de rolagem.
 * Garante sempre `1 <= page <= totalPages` mesmo quando filtros reduzem a lista.
 */
export function paginateItems<T>(
  allItems: readonly T[],
  requestedPage: number,
  pageSize: number,
): PaginatedSlice<T> {
  const safeSize = Math.max(1, Math.floor(pageSize));
  const totalItems = allItems.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / safeSize));
  const page = Math.max(1, Math.min(totalPages, Math.floor(requestedPage || 1)));

  const startOffset = (page - 1) * safeSize;
  const items = allItems.slice(startOffset, startOffset + safeSize);
  const startIndex = totalItems === 0 ? 0 : startOffset + 1;
  const endIndex = totalItems === 0 ? 0 : startOffset + items.length;

  return {
    items,
    page,
    totalPages,
    totalItems,
    startIndex,
    endIndex,
    hasPrev: page > 1,
    hasNext: page < totalPages,
  };
}
