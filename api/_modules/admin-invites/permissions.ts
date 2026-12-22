export {
  ADMIN_PERMISSION_KEYS,
  ADMIN_PERMISSION_LABELS,
  ALL_ADMIN_PERMISSIONS,
  NO_ADMIN_PERMISSIONS,
  SLOT_PERMISSION_MAP,
  canManageTeam,
  effectiveAdminAccessLevel,
  effectiveAdminPermissions,
  hasAdminPermission,
  normalizeAdminPermissions,
  type AdminAccessLevel,
  type AdminPermissionKey,
  type AdminPermissions,
} from '../../../src/types/adminPermissions.ts';

/**
 * Ator administrativo minimo usado pelos servicos deste modulo
 * (derivado de VerifiedAdminContext de server/lib/http.ts).
 */
export interface TeamActorProfile {
  readonly id: string;
  readonly role: 'owner' | 'admin';
  readonly admin_access_level: string | null;
  readonly admin_permissions: Record<string, boolean> | null;
}
