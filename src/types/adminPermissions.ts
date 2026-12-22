import type { AppNavId } from './layout.ts';

/**
 * Catalogo oficial de modulos do RBAC de equipe (11 chaves booleanas).
 * Fonte unica usada pelo boot context, pela gestao de convites/equipe
 * no frontend e pelos servicos serverless de convites administrativos.
 */
export const ADMIN_PERMISSION_KEYS = [
  'dashboard',
  'appointments',
  'pendencies',
  'clients',
  'services_showcase',
  'finance_cash',
  'loyalty_flow',
  'notifications',
  'reviews',
  'backup',
  'settings_team',
] as const;

export type AdminPermissionKey = (typeof ADMIN_PERMISSION_KEYS)[number];

export type AdminPermissions = Record<AdminPermissionKey, boolean>;

export type AdminAccessLevel = 'owner' | 'full' | 'custom';

export const ALL_ADMIN_PERMISSIONS: AdminPermissions = {
  dashboard: true,
  appointments: true,
  pendencies: true,
  clients: true,
  services_showcase: true,
  finance_cash: true,
  loyalty_flow: true,
  notifications: true,
  reviews: true,
  backup: true,
  settings_team: true,
};

export const NO_ADMIN_PERMISSIONS: AdminPermissions = {
  dashboard: false,
  appointments: false,
  pendencies: false,
  clients: false,
  services_showcase: false,
  finance_cash: false,
  loyalty_flow: false,
  notifications: false,
  reviews: false,
  backup: false,
  settings_team: false,
};

export const ADMIN_PERMISSION_LABELS: Record<AdminPermissionKey, string> = {
  dashboard: 'Dashboard',
  appointments: 'Agendamentos',
  pendencies: 'Pendências',
  clients: 'Clientes',
  services_showcase: 'Vitrine e Serviços',
  finance_cash: 'Caixa e Financeiro',
  loyalty_flow: 'Fidelidade',
  notifications: 'Notificações',
  reviews: 'Avaliações',
  backup: 'Backup',
  settings_team: 'Equipe e Configurações',
};

/**
 * Mapa tela administrativa -> modulo RBAC. Telas sem modulo mapeado
 * permanecem visiveis para toda a equipe (nunca escondidas por RBAC).
 */
export const SLOT_PERMISSION_MAP: Partial<Record<AppNavId, AdminPermissionKey>> = {
  'admin-dashboard': 'dashboard',
  'admin-agenda': 'appointments',
  'admin-crm': 'clients',
  'admin-servicos': 'services_showcase',
  'admin-fidelizacao': 'loyalty_flow',
  'admin-caixa': 'finance_cash',
  'admin-avaliacoes': 'reviews',
  'admin-equipe': 'settings_team',
  notificacoes: 'notifications',
};

type PartialPermissions = Partial<Record<string, unknown>> | null | undefined;

/**
 * Normaliza um mapa parcial de permissoes para o catalogo oficial:
 * owner/full sempre tudo verdadeiro; custom preserva os booleanos.
 */
export function normalizeAdminPermissions(
  accessLevel: string | null | undefined,
  permissions: PartialPermissions,
): AdminPermissions {
  const level = (accessLevel ?? '').toLowerCase();
  if (level === 'owner' || level === 'full') {
    return { ...ALL_ADMIN_PERMISSIONS };
  }
  const source: Partial<Record<string, unknown>> = permissions ?? {};
  const result = {} as AdminPermissions;
  for (const key of ADMIN_PERMISSION_KEYS) {
    result[key] = source[key] === true;
  }
  return result;
}

/** Nivel efetivo: owner sempre 'owner'; admin legado sem nivel vira 'full'. */
export function effectiveAdminAccessLevel(
  role: string | null | undefined,
  accessLevel: string | null | undefined,
): AdminAccessLevel | null {
  if (role === 'owner') return 'owner';
  if (role !== 'admin') return null;
  const level = (accessLevel ?? '').toLowerCase();
  if (level === 'custom' || level === 'full') return level;
  return 'full';
}

/** Permissoes efetivas ja resolvidas (owner e full sempre irrestritos). */
export function effectiveAdminPermissions(
  role: string | null | undefined,
  accessLevel: string | null | undefined,
  permissions: PartialPermissions,
): AdminPermissions {
  const level = effectiveAdminAccessLevel(role, accessLevel);
  if (level === 'owner' || level === 'full') {
    return { ...ALL_ADMIN_PERMISSIONS };
  }
  if (level === 'custom') {
    return normalizeAdminPermissions('custom', permissions);
  }
  return { ...NO_ADMIN_PERMISSIONS };
}

export function hasAdminPermission(
  role: string | null | undefined,
  accessLevel: string | null | undefined,
  permissions: PartialPermissions,
  moduleKey: AdminPermissionKey,
): boolean {
  return effectiveAdminPermissions(role, accessLevel, permissions)[moduleKey] === true;
}

/** Quem pode gerenciar equipe e convites (owner, full ou settings_team). */
export function canManageTeam(
  role: string | null | undefined,
  accessLevel: string | null | undefined,
  permissions: PartialPermissions,
): boolean {
  return hasAdminPermission(role, accessLevel, permissions, 'settings_team');
}
