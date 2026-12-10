import { getSupabaseClient } from '../lib/supabase';
import { extractApiErrorMessage, readApiJsonSafe } from '../utils/apiError';
import {
  applyStockAdjustment,
  type InventoryItemRecord,
  type InventoryMovementRecord,
} from '../utils/inventoryLogic';

const PREVIEW_STORAGE_KEY = 'mq:preview:inventory:v1';

export interface InventoryPayload {
  readonly items: InventoryItemRecord[];
  readonly movements: InventoryMovementRecord[];
  readonly isLocalFallback: boolean;
}

interface StoredInventoryState {
  readonly items: InventoryItemRecord[];
  readonly movements: InventoryMovementRecord[];
}

function buildDefaultPreviewInventory(): StoredInventoryState {
  const now = new Date().toISOString();
  const oneHourAgo = new Date(Date.now() - 3_600_000).toISOString();
  const yesterday = new Date(Date.now() - 86_400_000).toISOString();

  const items: InventoryItemRecord[] = [
    {
      id: 'inv-fibra-seda',
      name: 'Fibra de Vidro Seda Premium',
      category: 'Alongamento',
      sku: 'AL-001',
      unit: 'pacote',
      quantity: 2,
      minQuantity: 4,
      unitCost: 34.9,
      supplier: 'Studio Supply Manaus',
      updatedAt: oneHourAgo,
    },
    {
      id: 'inv-gel-base',
      name: 'Gel Base Estrutural Clear 15g',
      category: 'Géis e Acrílicos',
      sku: 'GL-012',
      unit: 'pote',
      quantity: 2,
      minQuantity: 3,
      unitCost: 52.0,
      supplier: 'Vòlia Oficial',
      updatedAt: oneHourAgo,
    },
    {
      id: 'inv-top-coat',
      name: 'Top Coat Selante Brilho Espelhado',
      category: 'Finalização',
      sku: 'FN-004',
      unit: 'frasco',
      quantity: 6,
      minQuantity: 3,
      unitCost: 44.5,
      supplier: 'Vòlia Oficial',
      updatedAt: yesterday,
    },
    {
      id: 'inv-primer',
      name: 'Primer Adesivador Sem Ácido',
      category: 'Preparação',
      sku: 'PR-007',
      unit: 'frasco',
      quantity: 1,
      minQuantity: 2,
      unitCost: 31.0,
      supplier: 'Beleza Pro Distribuidora',
      updatedAt: now,
    },
    {
      id: 'inv-lixa-100',
      name: 'Lixa Boomerang 100/180 Descartável',
      category: 'Descartáveis',
      sku: 'DS-018',
      unit: 'pacote',
      quantity: 9,
      minQuantity: 4,
      unitCost: 22.0,
      supplier: 'Beleza Pro Distribuidora',
      updatedAt: yesterday,
    },
    {
      id: 'inv-alcool-70',
      name: 'Álcool 70% Higienizador 1L',
      category: 'Biossegurança',
      sku: 'BS-003',
      unit: 'litro',
      quantity: 4,
      minQuantity: 3,
      unitCost: 16.5,
      supplier: 'MedClean AM',
      updatedAt: yesterday,
    },
    {
      id: 'inv-oleo-cuticula',
      name: 'Óleo Hidratante de Cutículas Dourado',
      category: 'Finalização',
      sku: 'FN-019',
      unit: 'frasco',
      quantity: 7,
      minQuantity: 3,
      unitCost: 28.0,
      supplier: 'Studio Supply Manaus',
      updatedAt: yesterday,
    },
    {
      id: 'inv-luvas-p',
      name: 'Luvas Nitrílicas Pretas Tam. P (cx 100)',
      category: 'Biossegurança',
      sku: 'BS-011',
      unit: 'caixa',
      quantity: 2,
      minQuantity: 2,
      unitCost: 39.9,
      supplier: 'MedClean AM',
      updatedAt: oneHourAgo,
    },
  ];

  const movements: InventoryMovementRecord[] = [
    {
      id: 'mov-init-1',
      itemId: 'inv-gel-base',
      itemName: 'Gel Base Estrutural Clear 15g',
      type: 'out',
      delta: -1,
      previousQuantity: 3,
      newQuantity: 2,
      reason: 'Consumo em atendimentos de fibra',
      actorName: 'Mariane Quintiliano',
      createdAt: oneHourAgo,
    },
    {
      id: 'mov-init-2',
      itemId: 'inv-top-coat',
      itemName: 'Top Coat Selante Brilho Espelhado',
      type: 'in',
      delta: 3,
      previousQuantity: 3,
      newQuantity: 6,
      reason: 'Reposição de pedido mensal',
      actorName: 'Mariane Quintiliano',
      createdAt: yesterday,
    },
  ];

  return { items, movements };
}

function loadLocalInventory(): StoredInventoryState {
  if (typeof window === 'undefined') {
    return buildDefaultPreviewInventory();
  }
  try {
    const raw = window.localStorage.getItem(PREVIEW_STORAGE_KEY);
    if (!raw) {
      const defaults = buildDefaultPreviewInventory();
      window.localStorage.setItem(PREVIEW_STORAGE_KEY, JSON.stringify(defaults));
      return defaults;
    }
    const parsed = JSON.parse(raw) as Partial<StoredInventoryState>;
    if (Array.isArray(parsed.items) && Array.isArray(parsed.movements)) {
      return {
        items: parsed.items,
        movements: parsed.movements,
      };
    }
  } catch {
    // ignora cache corrompido
  }
  return buildDefaultPreviewInventory();
}

function saveLocalInventory(state: StoredInventoryState): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PREVIEW_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // quota cheia
  }
}

async function buildAdminHeaders(
  sessionToken?: string | null,
  json = false,
): Promise<Record<string, string>> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (json) headers['Content-Type'] = 'application/json';
  if (sessionToken) {
    headers.Authorization = `Bearer ${sessionToken}`;
    return headers;
  }
  const client = getSupabaseClient();
  if (client) {
    const { data } = await client.auth.getSession();
    if (data.session?.access_token) {
      headers.Authorization = `Bearer ${data.session.access_token}`;
    }
  }
  return headers;
}

export async function fetchInventory(
  sessionToken?: string | null,
): Promise<InventoryPayload> {
  const client = getSupabaseClient();
  if (!client && !sessionToken) {
    const local = loadLocalInventory();
    return { ...local, isLocalFallback: true };
  }

  try {
    const headers = await buildAdminHeaders(sessionToken);
    const response = await fetch('/api/admin/finance?resource=inventory', {
      method: 'GET',
      headers,
    });
    const payload = await readApiJsonSafe<{
      readonly ok?: boolean;
      readonly tableReady?: boolean;
      readonly items?: InventoryItemRecord[];
      readonly movements?: InventoryMovementRecord[];
      readonly error?: unknown;
    }>(response);

    if (response.ok && payload?.ok && payload.tableReady !== false) {
      return {
        items: payload.items ?? [],
        movements: payload.movements ?? [],
        isLocalFallback: false,
      };
    }

    // Se a tabela ainda não foi criada no Supabase, oferece persistência local segura
    if (payload?.tableReady === false || !client) {
      const local = loadLocalInventory();
      return { ...local, isLocalFallback: true };
    }

    throw new Error(
      extractApiErrorMessage(
        payload,
        'Não foi possível carregar o controle de estoque.',
      ),
    );
  } catch {
    const local = loadLocalInventory();
    return { ...local, isLocalFallback: true };
  }
}

export async function adjustInventoryItem(
  input: {
    readonly item: InventoryItemRecord;
    readonly delta: number;
    readonly reason?: string;
    readonly actorName?: string;
    readonly isLocalFallback: boolean;
  },
  sessionToken?: string | null,
): Promise<{
  readonly changed: boolean;
  readonly item: InventoryItemRecord;
  readonly movement: InventoryMovementRecord | null;
}> {
  if (input.isLocalFallback || (!getSupabaseClient() && !sessionToken)) {
    const current = loadLocalInventory();
    const target =
      current.items.find((i) => i.id === input.item.id) ?? input.item;
    const adjusted = applyStockAdjustment(target, input.delta, {
      reason: input.reason,
      actorName: input.actorName ?? 'Mariane Quintiliano',
    });
    if (!adjusted.changed) {
      return { changed: false, item: target, movement: null };
    }
    const nextItems = current.items.map((i) =>
      i.id === target.id ? adjusted.updatedItem : i,
    );
    const nextMovements = adjusted.movement
      ? [adjusted.movement, ...current.movements].slice(0, 150)
      : current.movements;
    saveLocalInventory({ items: nextItems, movements: nextMovements });
    return {
      changed: true,
      item: adjusted.updatedItem,
      movement: adjusted.movement,
    };
  }

  const headers = await buildAdminHeaders(sessionToken, true);
  const response = await fetch('/api/admin/finance', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      action: 'adjust-inventory',
      itemId: input.item.id,
      delta: input.delta,
      reason: input.reason ?? '',
    }),
  });
  const payload = await readApiJsonSafe<{
    readonly ok?: boolean;
    readonly changed?: boolean;
    readonly item?: InventoryItemRecord;
    readonly movement?: InventoryMovementRecord | null;
    readonly error?: unknown;
  }>(response);

  if (!response.ok || !payload?.ok || !payload.item) {
    throw new Error(
      extractApiErrorMessage(
        payload,
        'Não foi possível registrar o ajuste de estoque.',
      ),
    );
  }

  return {
    changed: Boolean(payload.changed),
    item: payload.item,
    movement: payload.movement ?? null,
  };
}

export async function createInventoryItem(
  input: {
    readonly name: string;
    readonly category: string;
    readonly sku: string;
    readonly unit: string;
    readonly quantity: number;
    readonly minQuantity: number;
    readonly unitCost: number;
    readonly supplier: string;
    readonly isLocalFallback: boolean;
  },
  sessionToken?: string | null,
): Promise<{
  readonly item: InventoryItemRecord;
  readonly movement: InventoryMovementRecord | null;
}> {
  if (input.isLocalFallback || (!getSupabaseClient() && !sessionToken)) {
    const current = loadLocalInventory();
    const nowIso = new Date().toISOString();
    const item: InventoryItemRecord = {
      id: `inv-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: input.name.trim(),
      category: input.category.trim(),
      sku: input.sku.trim(),
      unit: input.unit.trim() || 'un',
      quantity: Math.max(0, Math.floor(input.quantity)),
      minQuantity: Math.max(0, Math.floor(input.minQuantity)),
      unitCost: Math.max(0, Number(input.unitCost) || 0),
      supplier: input.supplier.trim(),
      updatedAt: nowIso,
    };
    const movement: InventoryMovementRecord | null =
      item.quantity > 0
        ? {
            id: `mov-${Date.now()}`,
            itemId: item.id,
            itemName: item.name,
            type: 'in',
            delta: item.quantity,
            previousQuantity: 0,
            newQuantity: item.quantity,
            reason: 'Cadastro inicial em estoque',
            actorName: 'Mariane Quintiliano',
            createdAt: nowIso,
          }
        : null;
    saveLocalInventory({
      items: [item, ...current.items],
      movements: movement ? [movement, ...current.movements] : current.movements,
    });
    return { item, movement };
  }

  const headers = await buildAdminHeaders(sessionToken, true);
  const response = await fetch('/api/admin/finance', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      action: 'create-inventory-item',
      name: input.name,
      category: input.category,
      sku: input.sku,
      unit: input.unit,
      quantity: input.quantity,
      minQuantity: input.minQuantity,
      unitCost: input.unitCost,
      supplier: input.supplier,
    }),
  });
  const payload = await readApiJsonSafe<{
    readonly ok?: boolean;
    readonly item?: InventoryItemRecord;
    readonly movement?: InventoryMovementRecord | null;
    readonly error?: unknown;
  }>(response);

  if (!response.ok || !payload?.ok || !payload.item) {
    throw new Error(
      extractApiErrorMessage(
        payload,
        'Não foi possível adicionar o produto ao estoque.',
      ),
    );
  }

  return {
    item: payload.item,
    movement: payload.movement ?? null,
  };
}

export async function deleteInventoryItem(
  itemId: string,
  isLocalFallback: boolean,
  sessionToken?: string | null,
): Promise<void> {
  if (isLocalFallback || (!getSupabaseClient() && !sessionToken)) {
    const current = loadLocalInventory();
    saveLocalInventory({
      items: current.items.filter((i) => i.id !== itemId),
      movements: current.movements,
    });
    return;
  }

  const headers = await buildAdminHeaders(sessionToken);
  const response = await fetch(
    `/api/admin/finance?inventoryItemId=${encodeURIComponent(itemId)}`,
    {
      method: 'DELETE',
      headers,
    },
  );
  const payload = await readApiJsonSafe<{
    readonly ok?: boolean;
    readonly error?: unknown;
  }>(response);

  if (!response.ok || !payload?.ok) {
    throw new Error(
      extractApiErrorMessage(payload, 'Não foi possível excluir o item.'),
    );
  }
}
