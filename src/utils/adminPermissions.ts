import {
  ADMIN_PERMISSION_KEYS,
  ADMIN_PERMISSION_LABELS,
  ALL_ADMIN_PERMISSIONS,
  NO_ADMIN_PERMISSIONS,
  SLOT_PERMISSION_MAP,
  canManageTeam as canManageTeamRaw,
  effectiveAdminAccessLevel,
  effectiveAdminPermissions,
  hasAdminPermission as hasAdminPermissionByArgs,
  normalizeAdminPermissions,
  type AdminAccessLevel,
  type AdminPermissionKey,
  type AdminPermissions,
} from '../types/adminPermissions';
import type { AppNavId } from '../types/layout';

export {
  ADMIN_PERMISSION_KEYS,
  ADMIN_PERMISSION_LABELS,
  ALL_ADMIN_PERMISSIONS,
  NO_ADMIN_PERMISSIONS,
  SLOT_PERMISSION_MAP,
  effectiveAdminAccessLevel,
  effectiveAdminPermissions,
  normalizeAdminPermissions,
};

export type { AdminAccessLevel, AdminPermissionKey, AdminPermissions };
export type AdminPermissionsMap = AdminPermissions;

export interface AdminPermissionModuleMeta {
  readonly key: AdminPermissionKey;
  readonly title: string;
  readonly description: string;
}

/**
 * Catálogo detalhado das 11 chaves padronizadas de permissões administrativas.
 * Zero símbolo "&" em textos exibidos ao usuário (sempre "e").
 */
export const ADMIN_PERMISSION_MODULES: readonly AdminPermissionModuleMeta[] = [
  {
    key: 'dashboard',
    title: 'Início e Fila de Hoje',
    description: 'Painel executivo, fila de atendimentos do dia e indicadores.',
  },
  {
    key: 'appointments',
    title: 'Gestão de Agendamentos e Agenda',
    description: 'Reservas, bloqueios de horários, status e atendimentos.',
  },
  {
    key: 'pendencies',
    title: 'Pendências e Reagendamentos',
    description: 'Central de pendências, atrasos e decisões de reagendamento.',
  },
  {
    key: 'clients',
    title: 'Clientes Cadastrados e Pré-cadastrados',
    description: 'Fichas de clientes, histórico, moderação e pré-cadastros.',
  },
  {
    key: 'services_showcase',
    title: 'Serviços, Vitrine e Destaques',
    description: 'Catálogo de serviços, preços, durações, fotos e vídeos.',
  },
  {
    key: 'finance_cash',
    title: 'Caixa, Pagamentos e Fechamento Mensal',
    description: 'Entradas, saídas, recibos digitais e fechamento financeiro.',
  },
  {
    key: 'loyalty_flow',
    title: 'Fidelidade e Fluxo de Clientes',
    description: 'Cartão fidelidade, carimbos, prêmios e retorno de clientes.',
  },
  {
    key: 'notifications',
    title: 'Central de Notificações',
    description: 'Avisos do estúdio, detalhes de eventos e leitura.',
  },
  {
    key: 'reviews',
    title: 'Avaliações de Clientes',
    description: 'Moderação e acompanhamento de avaliações pós-atendimento.',
  },
  {
    key: 'backup',
    title: 'Backup e Restauração',
    description: 'Cofre de backups nativos, restauração e relatórios em PDF.',
  },
  {
    key: 'settings_team',
    title: 'Configurações, Arquivos e Equipe',
    description: 'Convites de administradores, permissões e arquivos.',
  },
] as const;

export interface AdminPermissionProfileLike {
  readonly role?: string | null;
  readonly admin_access_level?: string | null;
  readonly adminAccessLevel?: string | null;
  readonly accessLevel?: string | null;
  readonly admin_permissions?: Partial<Record<string, unknown>> | null;
  readonly adminPermissions?: Partial<Record<string, unknown>> | null;
  readonly permissions?: Partial<Record<string, unknown>> | null;
}

export function extractProfileRbac(
  profile: AdminPermissionProfileLike | null | undefined,
): {
  readonly role: string | null;
  readonly accessLevel: string | null;
  readonly permissions: Partial<Record<string, unknown>> | null;
} {
  if (!profile) {
    return { role: null, accessLevel: null, permissions: null };
  }
  return {
    role: profile.role ?? null,
    accessLevel:
      profile.admin_access_level ??
      profile.adminAccessLevel ??
      profile.accessLevel ??
      null,
    permissions:
      profile.admin_permissions ??
      profile.adminPermissions ??
      profile.permissions ??
      null,
  };
}

/**
 * Helper oficial de verificação granular de permissão administrativa:
 * - Retorna true se role === 'owner' OU admin_access_level === 'owner' OU 'full' (ou admin legado sem nível);
 * - Se admin_access_level === 'custom', retorna Boolean(admin_permissions?.[moduleKey]);
 * - Para clientes ou perfis ausentes, retorna false.
 */
export function hasAdminPermission(
  profile: AdminPermissionProfileLike | null | undefined,
  moduleKey: AdminPermissionKey,
): boolean {
  if (!profile) return false;
  const { role, accessLevel, permissions } = extractProfileRbac(profile);
  const normalizedLevel = (accessLevel ?? '').trim().toLowerCase();
  if (role === 'owner' || normalizedLevel === 'owner') {
    return true;
  }
  return hasAdminPermissionByArgs(role, accessLevel, permissions, moduleKey);
}

/** Verifica se o perfil pode gerenciar equipe e convites administrativos. */
export function canManageAdminTeam(
  profile: AdminPermissionProfileLike | null | undefined,
): boolean {
  if (!profile) return false;
  const { role, accessLevel, permissions } = extractProfileRbac(profile);
  return canManageTeamRaw(role, accessLevel, permissions);
}

/** Conta quantos dos 11 módulos estão habilitados em um mapa de permissões. */
export function countEnabledAdminPermissions(
  permissions: Partial<Record<string, unknown>> | null | undefined,
): number {
  if (!permissions) return 0;
  return ADMIN_PERMISSION_KEYS.reduce(
    (acc, key) => (permissions[key] === true ? acc + 1 : acc),
    0,
  );
}

/** Retorna a lista de rótulos dos módulos habilitados em ordem oficial. */
export function getEnabledPermissionModules(
  permissions: Partial<Record<string, unknown>> | null | undefined,
): readonly AdminPermissionModuleMeta[] {
  if (!permissions) return [];
  return ADMIN_PERMISSION_MODULES.filter((mod) => permissions[mod.key] === true);
}

/** Verifica se um slot administrativo específico está liberado para o perfil. */
export function canAccessAdminSlot(
  profile: AdminPermissionProfileLike | null | undefined,
  slotId: AppNavId,
): boolean {
  if (!profile) return false;
  if (profile.role === 'owner') return true;
  if (profile.role !== 'admin') return false;
  const moduleKey = SLOT_PERMISSION_MAP[slotId];
  if (!moduleKey) return true;
  return hasAdminPermission(profile, moduleKey);
}

/** Verifica se um pathname corresponde à rota pública de aceite de convite administrativo. */
export function isAdminInviteRedemptionPathname(pathname: string): boolean {
  const cleaned = pathname.split('?')[0].split('#')[0].replace(/\/+$/, '') || '/';
  return (
    cleaned === '/aceitar-convite' ||
    cleaned === '/aceitar-convite-admin' ||
    cleaned.endsWith('/aceitar-convite') ||
    cleaned.endsWith('/aceitar-convite-admin')
  );
}
