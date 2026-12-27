/**
 * Store central de Cache Inteligente em memória (isolado por conta/userId).
 *
 * Princípios:
 * 1. A 1ª visita a uma tela busca do banco exibindo o Skeleton padronizado.
 * 2. Da 2ª visita em diante, a tela lê sincronamente daqui com ZERO skeleton e ZERO refetch redundante.
 * 3. Alterações via Supabase Realtime, `get_app_data_versions()` ou mutações locais apenas marcam
 *    o domínio afetado como stale e disparam revalidação silenciosa em segundo plano (nunca limpam a UI).
 * 4. Ao trocar de conta ou clicar em Sair (`signOut`), `clearSmartDataCache()` limpa todos os dados
 *    da conta anterior para garantir isolamento absoluto entre contas.
 */

import {
  invalidateQueryCache,
  markQueryCacheStale,
  registerQueryCacheInvalidationHook,
} from '../utils/queryCache';

export type SmartCacheScope = 'user' | 'public';

export interface SmartCacheEntry<T = unknown> {
  readonly key: string;
  readonly data: T;
  readonly loadedAt: number;
  readonly stale: boolean;
  readonly scope: SmartCacheScope;
  readonly userId: string | null;
  readonly role?: string | null;
  readonly realtimeTables: readonly string[];
}

export type SmartCacheEventType = 'updated' | 'invalidated' | 'cleared';

export interface SmartCacheEvent {
  readonly type: SmartCacheEventType;
  readonly key: string;
  readonly backgroundRefresh?: boolean;
}

type CacheListener = (event: SmartCacheEvent) => void;

export const DEFAULT_SMART_STALE_TIME_MS = 5 * 60 * 1000;

/**
 * Mapa oficial entre tabelas com Supabase Realtime ativo (migration 20261217000000)
 * e os prefixos de chave de cache de cada domínio do sistema.
 */
export const REALTIME_TABLE_TO_CACHE_PREFIXES: Readonly<
  Record<string, readonly string[]>
> = {
  appointments: [
    'admin:dashboard',
    'admin:agenda',
    'admin:crm',
    'admin:reports',
    'admin:goals',
    'admin:pendencies',
    'active_appointments',
    'agenda_grid',
    'archived_appointments',
    'archives',
    'archives:',
    'client:dashboard',
    'client:appointments',
    'client_pendencies',
    'boot:open_pendencies_count',
    'client:history',
    'history',
    'client:booking',
    'appointments:',
    'finance:dashboard',
    'reports:',
    'slots:',
  ],
  payments: [
    'admin:dashboard',
    'admin:cash',
    'admin:reports',
    'admin:goals',
    'admin:pendencies',
    'admin:crm',
    'client:dashboard',
    'client:payments',
    'client:appointments',
    'finance:',
    'reports:',
  ],
  cash_transactions: [
    'admin:dashboard',
    'admin:cash',
    'admin:reports',
    'admin:goals',
    'finance:',
    'reports:',
  ],
  admin_pendencies: [
    'admin:dashboard',
    'admin:pendencies',
    'admin:agenda',
    'client_pendencies',
    'boot:open_pendencies_count',
    'notifications',
    'pendencies:',
  ],
  appointment_renewal_requests: [
    'admin:dashboard',
    'admin:agenda',
    'admin:pendencies',
    'client:appointments',
    'client_pendencies',
    'boot:open_pendencies_count',
    'appointments:',
    'pendencies:',
  ],
  copyright_contracts: [
    'copyright_contract',
    'pendencies',
    'admin_pendencies',
    'admin:pendencies',
    'boot',
  ],
  services: [
    'public:catalog',
    'showcase_services',
    'admin:services',
    'admin:agenda',
    'client:booking',
    'catalog:',
  ],
  profiles: [
    'admin:crm',
    'admin:agenda',
    'admin:dashboard',
    'admin:team',
    'client:profile',
    'client:dashboard',
    'appointments:',
    'finance:crm',
  ],
  pre_registered_clients: [
    'pre_registered_clients',
    'admin:crm',
    'admin:agenda',
    'admin:dashboard',
    'appointments:',
    'finance:crm',
  ],
  direct_messages: [
    'admin:messages',
    'client:messages',
    'client:payments',
  ],
  direct_conversations: [
    'admin:messages',
    'client:messages',
  ],
  notification_events: [
    'notifications',
    'admin_notifications',
    'client_notifications',
    'boot:unread_notifications_count',
    'admin:dashboard',
    'client:dashboard',
  ],
  waitlist_entries: [
    'admin:agenda',
    'admin:dashboard',
    'client:appointments',
    'client:booking',
    'appointments:',
  ],
  blocked_times: [
    'schedule_blocks',
    'agenda_grid',
    'day_slots',
    'appointments',
    'appointments:',
    'admin:agenda',
    'client:booking',
    'slots:',
  ],
  bot_health_state: [
    'admin:dashboard',
    'admin:bot',
    'admin:settings',
  ],
  gmail_push_bot_queue: [
    'admin:dashboard',
    'admin:bot',
    'admin:settings',
  ],
  client_experience_config: [
    'public:client-experience-config',
    'public:catalog',
    'client:dashboard',
    'client:appointments',
    'client:loyalty',
    'admin:settings',
    'help-center:client',
  ],
  loyalty_transactions: [
    'client:loyalty',
    'client:dashboard',
    'admin:crm',
    'admin:reports',
    'finance:crm',
  ],
  reviews: [
    'public:reviews',
    'public:catalog',
    'admin:reviews',
    'admin:reports',
    'client:dashboard',
    'client:appointments',
    'client:history',
    'history',
  ],
  inventory_items: [
    'admin:inventory',
    'admin:reports',
    'admin:dashboard',
  ],
  business_goals: [
    'admin:goals',
    'admin:reports',
    'admin:dashboard',
  ],
  help_center_topics: ['help-center:'],
};

/**
 * Mapa entre os nomes de domínios retornados pela RPC `get_app_data_versions()`
 * e os prefixos das chaves de cache no frontend.
 */
export const VERSION_DOMAIN_TO_CACHE_PREFIXES: Readonly<
  Record<string, readonly string[]>
> = {
  appointments: [
    'admin:dashboard',
    'admin:agenda',
    'admin:reports',
    'admin:goals',
    'active_appointments',
    'agenda_grid',
    'archived_appointments',
    'archives',
    'archives:',
    'appointments:',
    'reports:',
  ],
  active_appointments: [
    'active_appointments',
    'admin:agenda',
    'agenda_grid',
    'appointments:',
  ],
  agenda_grid: ['agenda_grid', 'admin:agenda', 'appointments:'],
  archived_appointments: ['archived_appointments', 'archives', 'archives:'],
  archives: ['archives', 'archives:', 'archived_appointments'],
  pendencies: [
    'admin:pendencies',
    'admin:dashboard',
    'admin:agenda',
    'client_pendencies',
    'boot:open_pendencies_count',
    'pendencies:',
  ],
  client_pendencies: [
    'client_pendencies',
    'boot:open_pendencies_count',
    'client:dashboard',
  ],
  clients: [
    'pre_registered_clients',
    'admin:crm',
    'admin:agenda',
    'admin:dashboard',
    'admin:team',
    'appointments:',
    'finance:crm',
  ],
  pre_registered_clients: [
    'pre_registered_clients',
    'admin:crm',
    'admin:agenda',
    'admin:dashboard',
    'finance:crm',
  ],
  dashboard: ['admin:dashboard', 'finance:dashboard', 'client:dashboard'],
  services: [
    'public:catalog',
    'showcase_services',
    'admin:services',
    'client:booking',
    'catalog:',
  ],
  cash: [
    'admin:cash',
    'admin:dashboard',
    'admin:reports',
    'admin:goals',
    'finance:',
    'reports:',
  ],
  inventory: ['admin:inventory', 'admin:reports'],
  messages: ['admin:messages', 'client:messages'],
  notifications: [
    'notifications',
    'admin_notifications',
    'client_notifications',
    'admin:dashboard',
    'client:dashboard',
  ],
  bot_health: ['admin:bot', 'admin:dashboard', 'admin:settings'],
  settings: ['admin:settings', 'admin:hours', 'admin:bot', 'settings:'],
  my_appointments: [
    'client:dashboard',
    'client:appointments',
    'client_pendencies',
    'boot:open_pendencies_count',
    'client:history',
    'history',
    'client:booking',
    'appointments:client',
  ],
  my_payments: ['client:dashboard', 'client:payments', 'finance:client'],
  my_messages: ['client:messages', 'client:payments'],
  my_notifications: [
    'notifications',
    'client_notifications',
    'boot:unread_notifications_count',
    'client:dashboard',
  ],
  waitlist: ['client:appointments', 'client:booking'],
  profile: ['client:profile', 'client:dashboard'],
  loyalty: ['client:loyalty', 'client:dashboard', 'admin:crm', 'admin:reports'],
  reviews: [
    'public:reviews',
    'admin:reviews',
    'admin:reports',
    'client:dashboard',
    'client:history',
    'history',
  ],
  goals: ['admin:goals', 'admin:reports', 'admin:dashboard'],
  client_experience: [
    'public:client-experience-config',
    'public:catalog',
    'client:dashboard',
    'client:appointments',
    'admin:settings',
    'help-center:client',
  ],
  help_center: ['help-center:'],
};

const cacheMap = new Map<string, SmartCacheEntry<unknown>>();
const inFlightMap = new Map<string, Promise<unknown>>();
const listenersMap = new Map<string, Set<CacheListener>>();
let activeUserScope: string | null = null;
let activeRoleScope: string | null = null;

function normalizeScopeRole(role: string | null | undefined): string | null {
  if (!role || !role.trim()) return null;
  return role.trim().toLowerCase();
}

function buildStorageKey(key: string, scope: SmartCacheScope): string {
  if (scope === 'public') {
    return `public::${key}`;
  }
  const rolePart = activeRoleScope ?? 'anon';
  const userPart = activeUserScope ?? 'anon';
  return `${rolePart}:${userPart}:${key}`;
}

function notifyKey(
  key: string,
  type: SmartCacheEventType,
  backgroundRefresh?: boolean,
): void {
  const listeners = listenersMap.get(key);
  if (!listeners || listeners.size === 0) return;
  const event: SmartCacheEvent = { type, key, backgroundRefresh };
  for (const listener of listeners) {
    try {
      listener(event);
    } catch {
      // Isola falhas individuais de assinantes
    }
  }
}

export function getSmartCacheUserScope(): string | null {
  return activeUserScope;
}

export function getSmartCacheRoleScope(): string | null {
  return activeRoleScope;
}

export function getSmartCacheSessionNamespace(): string {
  return `${activeRoleScope ?? 'anon'}:${activeUserScope ?? 'anon'}`;
}

/**
 * Define o escopo completo da sessão autenticada atual (`role` + `userId`).
 * Se mudar de conta OU de papel (ex.: Admin -> Cliente ou Cliente A -> Cliente B),
 * limpa imediatamente 100% dos dados privados da sessão anterior.
 */
export function setSmartCacheSessionScope(
  userId: string | null,
  role: string | null,
): void {
  const normalizedUser = userId && userId.trim() ? userId.trim() : null;
  const normalizedRole = normalizeScopeRole(role);
  if (
    activeUserScope === normalizedUser &&
    activeRoleScope === normalizedRole
  ) {
    return;
  }
  const hadPreviousSession =
    activeUserScope !== null || activeRoleScope !== null;
  activeUserScope = normalizedUser;
  activeRoleScope = normalizedRole;
  if (hadPreviousSession) {
    clearSmartDataCache({ includePublic: false });
  }
}

/**
 * Compatibilidade legada: define o `userId` do escopo atual preservando ou
 * limpando o cache privado ao trocar de conta.
 */
export function setSmartCacheUserScope(userId: string | null): void {
  setSmartCacheSessionScope(userId, activeRoleScope);
}

export function getSmartCacheEntry<T>(key: string): SmartCacheEntry<T> | null {
  const publicEntry = cacheMap.get(buildStorageKey(key, 'public'));
  if (publicEntry && publicEntry.scope === 'public') {
    return publicEntry as SmartCacheEntry<T>;
  }

  const privateEntry = cacheMap.get(buildStorageKey(key, 'user'));
  if (!privateEntry) return null;
  if (
    privateEntry.scope === 'user' &&
    (privateEntry.userId !== activeUserScope ||
      (privateEntry.role ?? null) !== activeRoleScope)
  ) {
    return null;
  }
  return privateEntry as SmartCacheEntry<T>;
}

export function getSmartCache<T>(key: string): T | undefined {
  return getSmartCacheEntry<T>(key)?.data;
}

export function hasSmartCacheLoaded(key: string): boolean {
  return getSmartCacheEntry(key) !== null;
}

export function setSmartCache<T>(
  key: string,
  data: T,
  options?: {
    readonly realtimeTables?: readonly string[];
    readonly scope?: SmartCacheScope;
  },
): SmartCacheEntry<T> {
  const scope: SmartCacheScope =
    options?.scope ?? (key.startsWith('public:') ? 'public' : 'user');
  const entry: SmartCacheEntry<T> = {
    key,
    data,
    loadedAt: Date.now(),
    stale: false,
    scope,
    userId: scope === 'user' ? activeUserScope : null,
    role: scope === 'user' ? activeRoleScope : null,
    realtimeTables: options?.realtimeTables ?? [],
  };
  const storageKey = buildStorageKey(key, scope);
  cacheMap.set(storageKey, entry);
  notifyKey(key, 'updated');
  return entry;
}

export function getOrCreateSmartInFlight<T>(
  key: string,
  factory: () => Promise<T>,
): Promise<T> {
  const scope: SmartCacheScope = key.startsWith('public:') ? 'public' : 'user';
  const storageKey = buildStorageKey(key, scope);
  const existing = inFlightMap.get(storageKey);
  if (existing) {
    return existing as Promise<T>;
  }
  const promise = Promise.resolve()
    .then(factory)
    .finally(() => {
      if (inFlightMap.get(storageKey) === promise) {
        inFlightMap.delete(storageKey);
      }
    });
  inFlightMap.set(storageKey, promise);
  return promise;
}

function matchesPrefixOrKey(cacheKey: string, pattern: string): boolean {
  if (!pattern) return false;
  if (cacheKey === pattern) return true;
  if (cacheKey.startsWith(`${pattern}:`)) return true;
  if (cacheKey.startsWith(pattern)) return true;
  return false;
}

export function patchSmartCache<T>(
  key: string,
  updater: (prev: T | undefined) => T,
  options?: {
    readonly realtimeTables?: readonly string[];
    readonly scope?: SmartCacheScope;
  },
): SmartCacheEntry<T> {
  const existing = getSmartCacheEntry<T>(key);
  const next = updater(existing?.data);
  return setSmartCache(key, next, {
    realtimeTables: options?.realtimeTables ?? existing?.realtimeTables,
    scope: options?.scope ?? existing?.scope,
  });
}

/**
 * Atualiza sincronamente todas as entradas do escopo da sessão atual que correspondem
 * a um prefixo (ex.: todas as páginas filtradas de `notifications:admin:` ou `notifications:client:`),
 * sem tocar dados de outras sessões ou papéis.
 */
export function patchSmartCacheByPrefix<T>(
  prefix: string,
  updater: (prev: T, key: string) => T | undefined,
): string[] {
  const cleanPrefix = prefix.trim();
  if (!cleanPrefix) return [];

  const updatedKeys: string[] = [];
  for (const [storageKey, entry] of cacheMap.entries()) {
    if (entry.scope === 'user') {
      if (
        entry.userId !== activeUserScope ||
        (entry.role ?? null) !== activeRoleScope
      ) {
        continue;
      }
    }
    if (!matchesPrefixOrKey(entry.key, cleanPrefix)) continue;
    const nextData = updater(entry.data as T, entry.key);
    if (nextData === undefined || nextData === entry.data) continue;
    cacheMap.set(storageKey, {
      ...entry,
      data: nextData,
      loadedAt: Date.now(),
    });
    updatedKeys.push(entry.key);
  }

  for (const key of updatedKeys) {
    notifyKey(key, 'updated');
  }

  return updatedKeys;
}

function expandDomainAliases(patterns: readonly string[]): string[] {
  const expanded = new Set<string>();
  for (const raw of patterns) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    expanded.add(trimmed);
    const mapped = VERSION_DOMAIN_TO_CACHE_PREFIXES[trimmed];
    if (mapped) {
      for (const prefix of mapped) {
        expanded.add(prefix);
      }
    }
  }
  return Array.from(expanded);
}

/**
 * Marca os domínios/chaves como desatualizados SEM apagar os dados em tela e
 * dispara atualização silenciosa em segundo plano para as telas montadas.
 */
export function invalidateSmartCache(
  keysOrPrefixes: readonly string[],
  options?: { readonly backgroundRefresh?: boolean },
): string[] {
  const normalizedPatterns = expandDomainAliases(keysOrPrefixes);
  if (normalizedPatterns.length === 0) return [];

  const backgroundRefresh = options?.backgroundRefresh !== false;
  const affectedKeys = new Set<string>();

  for (const [storageKey, entry] of cacheMap.entries()) {
    if (
      normalizedPatterns.some((pattern) =>
        matchesPrefixOrKey(entry.key, pattern),
      )
    ) {
      cacheMap.set(storageKey, { ...entry, stale: true });
      affectedKeys.add(entry.key);
    }
  }

  // Também notifica assinantes cuja chave ainda possa estar ativa mesmo sem entrada gravada
  for (const key of listenersMap.keys()) {
    if (normalizedPatterns.some((pattern) => matchesPrefixOrKey(key, pattern))) {
      affectedKeys.add(key);
    }
  }

  for (const key of affectedKeys) {
    notifyKey(key, 'invalidated', backgroundRefresh);
  }

  for (const pattern of normalizedPatterns) {
    markQueryCacheStale(pattern);
  }

  return Array.from(affectedKeys);
}

/**
 * Chamado pelo gerenciador global Realtime quando qualquer tabela monitorada muda no Supabase.
 */
export function invalidateSmartCacheByTable(tableName: string): string[] {
  const normalizedTable = tableName.trim().toLowerCase();
  if (!normalizedTable) return [];

  const prefixes = new Set<string>(
    REALTIME_TABLE_TO_CACHE_PREFIXES[normalizedTable] ?? [],
  );

  for (const entry of cacheMap.values()) {
    if (
      entry.realtimeTables.some(
        (tbl) => tbl.trim().toLowerCase() === normalizedTable,
      )
    ) {
      prefixes.add(entry.key);
    }
  }

  if (prefixes.size === 0) return [];
  return invalidateSmartCache(Array.from(prefixes), { backgroundRefresh: true });
}

/**
 * Compara dois payloads retornados pela RPC `get_app_data_versions()` e retorna
 * apenas os nomes dos domínios cuja assinatura mudou.
 */
export function computeChangedDomainsFromVersions(
  previous: Readonly<Record<string, unknown>> | null,
  next: Readonly<Record<string, unknown>> | null,
): string[] {
  if (!next || typeof next !== 'object') return [];
  if (!previous || typeof previous !== 'object') return [];

  const changed: string[] = [];
  const allKeys = new Set([...Object.keys(previous), ...Object.keys(next)]);
  for (const domain of allKeys) {
    if (domain === 'ok' || domain === 'role' || domain === 'checked_at') {
      continue;
    }
    const prevSerialized = JSON.stringify(previous[domain] ?? null);
    const nextSerialized = JSON.stringify(next[domain] ?? null);
    if (prevSerialized !== nextSerialized) {
      changed.push(domain);
    }
  }
  return changed;
}

export function mapVersionDomainsToCachePrefixes(
  domains: readonly string[],
): string[] {
  const prefixes = new Set<string>();
  for (const domain of domains) {
    const mapped = VERSION_DOMAIN_TO_CACHE_PREFIXES[domain];
    if (mapped) {
      for (const prefix of mapped) {
        prefixes.add(prefix);
      }
    } else if (domain.trim()) {
      prefixes.add(domain.trim());
    }
  }
  return Array.from(prefixes);
}

/**
 * Limpa imediatamente o cache inteligente ao sair da conta (`signOut`) ou trocar de usuário.
 */
export function clearSmartDataCache(options?: {
  readonly includePublic?: boolean;
}): void {
  const includePublic = options?.includePublic === true;
  const clearedLogicalKeys = new Set<string>();

  for (const [storageKey, entry] of cacheMap.entries()) {
    if (includePublic || entry.scope !== 'public') {
      cacheMap.delete(storageKey);
      inFlightMap.delete(storageKey);
      clearedLogicalKeys.add(entry.key);
    }
  }

  for (const storageKey of Array.from(inFlightMap.keys())) {
    if (includePublic || !storageKey.startsWith('public::')) {
      inFlightMap.delete(storageKey);
    }
  }

  // Limpa também todas as entradas do cache de serviços legados (isolamento estrito entre contas)
  invalidateQueryCache(undefined, { silent: true });

  if (includePublic) {
    activeUserScope = null;
    activeRoleScope = null;
  }

  for (const key of clearedLogicalKeys) {
    notifyKey(key, 'cleared');
  }
}

export function subscribeSmartCache(
  key: string,
  listener: CacheListener,
): () => void {
  let set = listenersMap.get(key);
  if (!set) {
    set = new Set<CacheListener>();
    listenersMap.set(key, set);
  }
  set.add(listener);

  return () => {
    const current = listenersMap.get(key);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) {
      listenersMap.delete(key);
    }
  };
}

export function getSmartCacheSnapshotSize(): number {
  return cacheMap.size;
}

const LEGACY_PREFIX_TO_SMART_DOMAINS: Readonly<
  Record<string, readonly string[]>
> = {
  'appointments:': [
    'admin:agenda',
    'admin:dashboard',
    'client:appointments',
    'client:history',
    'history',
    'client:dashboard',
  ],
  'finance:': [
    'admin:cash',
    'admin:dashboard',
    'admin:crm',
    'client:payments',
    'client:dashboard',
  ],
  'reports:': ['admin:reports', 'admin:dashboard'],
  'catalog:': [
    'public:catalog',
    'showcase_services',
    'admin:services',
    'client:booking',
  ],
  'settings:': ['admin:settings', 'admin:hours'],
  'goals:': ['admin:goals'],
  'pendencies:': ['admin:pendencies', 'admin:dashboard'],
};

export const SMART_CACHE_SCHEMA_VERSION_STORAGE_KEY =
  'mq_smart_cache_schema_version';
export const SMART_CACHE_ARCHIVE_RULE_VERSION =
  '20261222_pendencies_time_window_v4_session_isolation';

/**
 * Garante que dispositivos com sessão aberta ou cache local anterior às
 * atualizações de arquivamento e janela canônica de horários de pendências
 * (2026-12-22) invalidem imediatamente chaves antigas na primeira carga.
 */
export function ensureSmartCacheSchemaVersion(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const current = window.localStorage.getItem(
      SMART_CACHE_SCHEMA_VERSION_STORAGE_KEY,
    );
    if (current === SMART_CACHE_ARCHIVE_RULE_VERSION) {
      return false;
    }

    const keysToRemove: string[] = [];
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const storageKey = window.localStorage.key(index);
      if (!storageKey) continue;
      if (
        storageKey.includes('appointments') ||
        storageKey.includes('agenda_grid') ||
        storageKey.includes('archives') ||
        storageKey.includes('pendencies') ||
        storageKey.includes('admin_pendencies') ||
        storageKey.includes('client_pendencies')
      ) {
        keysToRemove.push(storageKey);
      }
    }
    for (const key of keysToRemove) {
      window.localStorage.removeItem(key);
    }

    window.localStorage.setItem(
      SMART_CACHE_SCHEMA_VERSION_STORAGE_KEY,
      SMART_CACHE_ARCHIVE_RULE_VERSION,
    );

    invalidateQueryCache('appointments:', { silent: true });
    invalidateQueryCache('pendencies:', { silent: true });
    invalidateSmartCache(
      [
        'appointments',
        'active_appointments',
        'agenda_grid',
        'archived_appointments',
        'archives',
        'pendencies',
        'admin:pendencies',
        'admin_pendencies',
        'client_pendencies',
        'boot:open_pendencies_count',
      ],
      { backgroundRefresh: true },
    );
    return true;
  } catch {
    return false;
  }
}

registerQueryCacheInvalidationHook((prefix) => {
  if (!prefix) return;
  const targets = LEGACY_PREFIX_TO_SMART_DOMAINS[prefix] ?? [prefix];
  invalidateSmartCache(targets, { backgroundRefresh: true });
});

ensureSmartCacheSchemaVersion();
