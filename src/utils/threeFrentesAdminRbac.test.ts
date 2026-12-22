import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import {
  ADMIN_PERMISSION_MODULES,
  canAccessAdminSlot,
  canManageAdminTeam,
  countEnabledAdminPermissions,
  getEnabledPermissionModules,
  hasAdminPermission,
  isAdminInviteRedemptionPathname,
} from './adminPermissions.ts';
import {
  getDefaultSlotForRole,
  getSlotsForRole,
  resolveSlotForRole,
} from '../routes/slots.ts';
import {
  ADMIN_PERMISSION_KEYS,
  NO_ADMIN_PERMISSIONS,
} from '../types/adminPermissions.ts';

const ROOT = resolve(process.cwd());

function readSource(relPath: string): string {
  return readFileSync(join(ROOT, relPath), 'utf8');
}

// ============================================================================
// TESTE A — RBAC Granular, Convites e Protecao do Owner
// ============================================================================

test('Frente 1 (A1): catalogo de permissoes contem os 11 modulos oficiais sem simbolo "&"', () => {
  assert.equal(ADMIN_PERMISSION_MODULES.length, 11);
  assert.deepEqual(
    ADMIN_PERMISSION_MODULES.map((m) => m.key),
    [...ADMIN_PERMISSION_KEYS],
  );
  for (const mod of ADMIN_PERMISSION_MODULES) {
    assert.ok(mod.title.trim().length > 0, `title ausente para ${mod.key}`);
    assert.ok(
      mod.description.trim().length > 0,
      `description ausente para ${mod.key}`,
    );
    assert.ok(
      !mod.title.includes('&') && !mod.description.includes('&'),
      `simbolo "&" proibido no modulo ${mod.key}`,
    );
  }
});

test('Frente 1 (A2): owner e admin acesso total mantem 100% dos modulos irrestritos', () => {
  const ownerProfile = {
    role: 'owner' as const,
    adminAccessLevel: 'owner' as const,
    adminPermissions: NO_ADMIN_PERMISSIONS,
  };
  for (const key of ADMIN_PERMISSION_KEYS) {
    assert.equal(hasAdminPermission(ownerProfile, key), true);
  }
  assert.equal(canManageAdminTeam(ownerProfile), true);
  assert.equal(canAccessAdminSlot(ownerProfile, 'admin-caixa'), true);
  assert.equal(canAccessAdminSlot(ownerProfile, 'admin-equipe'), true);

  const fullAdmin = {
    role: 'admin' as const,
    adminAccessLevel: 'full' as const,
    adminPermissions: NO_ADMIN_PERMISSIONS,
  };
  for (const key of ADMIN_PERMISSION_KEYS) {
    assert.equal(hasAdminPermission(fullAdmin, key), true);
  }
  assert.equal(canManageAdminTeam(fullAdmin), true);
});

test('Frente 1 (A3/A4): admin personalizado restringe sidebar, default slot e rotas bloqueadas', () => {
  const customReception = {
    role: 'admin' as const,
    adminAccessLevel: 'custom' as const,
    adminPermissions: {
      ...NO_ADMIN_PERMISSIONS,
      appointments: true,
      clients: true,
    },
  };

  assert.equal(hasAdminPermission(customReception, 'appointments'), true);
  assert.equal(hasAdminPermission(customReception, 'clients'), true);
  assert.equal(hasAdminPermission(customReception, 'dashboard'), false);
  assert.equal(hasAdminPermission(customReception, 'finance_cash'), false);
  assert.equal(hasAdminPermission(customReception, 'backup'), false);
  assert.equal(hasAdminPermission(customReception, 'settings_team'), false);
  assert.equal(canManageAdminTeam(customReception), false);
  assert.equal(
    countEnabledAdminPermissions(customReception.adminPermissions),
    2,
  );
  assert.deepEqual(
    getEnabledPermissionModules(customReception.adminPermissions).map(
      (m) => m.key,
    ),
    ['appointments', 'clients'],
  );

  // Slots visiveis ocultam Caixa, Dashboard, Notificacoes e Equipe
  const slots = getSlotsForRole('admin', {
    accessLevel: 'custom',
    permissions: customReception.adminPermissions,
  });
  const slotIds = slots.map((s) => s.id);
  assert.ok(slotIds.includes('admin-agenda'));
  assert.ok(slotIds.includes('admin-crm'));
  assert.ok(!slotIds.includes('admin-dashboard'));
  assert.ok(!slotIds.includes('admin-caixa'));
  assert.ok(!slotIds.includes('admin-equipe'));
  assert.ok(!slotIds.includes('notificacoes'));

  // Default slot pula Dashboard (nao liberado) e vai para o primeiro modulo liberado
  const defaultSlot = getDefaultSlotForRole('admin', {
    accessLevel: 'custom',
    permissions: customReception.adminPermissions,
  });
  assert.equal(defaultSlot, 'admin-agenda');

  // Tentativa de acesso direto a #admin-caixa ou #admin-equipe cai com seguranca
  assert.equal(canAccessAdminSlot(customReception, 'admin-caixa'), false);
  assert.equal(canAccessAdminSlot(customReception, 'admin-equipe'), false);
  assert.equal(canAccessAdminSlot(customReception, 'admin-agenda'), true);

  assert.equal(
    resolveSlotForRole('#admin-caixa', 'admin', {
      accessLevel: 'custom',
      permissions: customReception.adminPermissions,
    }),
    'admin-agenda',
  );
  assert.equal(
    resolveSlotForRole('#admin-equipe', 'admin', {
      accessLevel: 'custom',
      permissions: customReception.adminPermissions,
    }),
    'admin-agenda',
  );
});

test('Frente 1 (A3): rotas publicas de aceite de convite sao reconhecidas em todos os formatos suportados', () => {
  assert.equal(isAdminInviteRedemptionPathname('/aceitar-convite'), true);
  assert.equal(isAdminInviteRedemptionPathname('/aceitar-convite-admin'), true);
  assert.equal(
    isAdminInviteRedemptionPathname('/gestao-mq-privado/aceitar-convite'),
    true,
  );
  assert.equal(
    isAdminInviteRedemptionPathname('/gestao-mq-privado/aceitar-convite/'),
    true,
  );
  assert.equal(isAdminInviteRedemptionPathname('/'), false);
  assert.equal(isAdminInviteRedemptionPathname('/concluir-cadastro'), false);
});

test('Frente 1 (A1/A2): UI de convites usa adminTeamService, aviso de e-mail exclusivo e sem window.confirm', () => {
  const managerSrc = readSource('src/components/admin/AdminInvitesManager.tsx');
  assert.ok(managerSrc.includes('adminTeamService'));
  assert.ok(managerSrc.includes('Marcar todos'));
  assert.ok(managerSrc.includes('Desmarcar todos'));
  assert.ok(managerSrc.includes('Convites Enviados'));
  assert.ok(managerSrc.includes('Administradores da Equipe'));
  assert.ok(
    managerSrc.includes('Utilize um e-mail exclusivo'),
    'Aviso de e-mail exclusivo para administracao deve estar visivel',
  );
  assert.ok(
    !/window\.(confirm|alert)\s*\(/.test(managerSrc),
    'AdminInvitesManager nao pode chamar window.confirm ou window.alert',
  );
});

// ============================================================================
// TESTE B — Notificacoes Recentes Clicaveis no Dashboard do Administrador
// ============================================================================

test('Frente 2 (B): AdminDashboardView torna itens de Notificacoes Recentes clicaveis com modal oficial e markNotificationRead', () => {
  const dashboardSrc = readSource('src/components/admin/AdminDashboardView.tsx');
  assert.ok(dashboardSrc.includes('NotificationDetailPage'));
  assert.ok(dashboardSrc.includes('markNotificationRead'));
  assert.ok(dashboardSrc.includes('dashboard-recent-notif-'));
  assert.ok(dashboardSrc.includes('dashboard-notification-detail-modal'));
  assert.ok(dashboardSrc.includes('invalidateSmartCache'));
  assert.ok(dashboardSrc.includes('invalidateQueryCache'));
  assert.ok(dashboardSrc.includes('cursor-pointer'));
  assert.ok(dashboardSrc.includes('active:scale-[0.99]'));
});

// ============================================================================
// TESTE C — Remocao Total dos Numeros em Fila de Hoje e Notificacoes (Mobile)
// ============================================================================

test('Frente 3 (C): botoes mobile Fila de Hoje e Notificacoes nao exibem numeros nem parenteses', () => {
  const dashboardSrc = readSource('src/components/admin/AdminDashboardView.tsx');
  assert.ok(
    !dashboardSrc.includes('Fila de Hoje ({todayQueue.length})'),
    'Numero antigo em Fila de Hoje ainda presente',
  );
  assert.ok(
    !dashboardSrc.includes(
      'Notificações ({metrics?.unreadNotificationsCount',
    ),
    'Numero antigo em Notificacoes ainda presente',
  );
  assert.ok(
    dashboardSrc.includes('data-testid="dashboard-mobile-tab-queue"'),
    'Botao Fila de Hoje mobile deve existir',
  );
  assert.ok(
    dashboardSrc.includes('data-testid="dashboard-mobile-tab-notifications"'),
    'Botao Notificacoes mobile deve existir',
  );
  assert.ok(
    !/Notificações\s*\(\s*\{/.test(dashboardSrc),
    'Nenhuma interpolacao de contagem permitida no rotulo Notificacoes',
  );
});

// ============================================================================
// TESTE D — Regressao Zero + Limite Vercel Hobby (<= 12 rotas diretas em /api)
// ============================================================================

test('Frente 3 (D): limite Vercel Hobby mantido (<= 12 rotas diretas em api/*.ts) e rotas de aceite no App.tsx antes do BootGate', () => {
  const apiEntries = readdirSync(join(ROOT, 'api')).filter(
    (name) => name.endsWith('.ts') && !name.startsWith('_'),
  );
  assert.ok(
    apiEntries.length <= 12,
    `Limite Vercel Hobby excedido: ${apiEntries.length} rotas em api/*.ts`,
  );

  const appSrc = readSource('src/App.tsx');
  const inviteCheckIdx = appSrc.indexOf('if (isAdminInviteRoute)');
  const bootGateIdx = appSrc.indexOf("if (bootScreen === 'boot_gate')");
  assert.ok(inviteCheckIdx > 0, 'Rota isAdminInviteRoute ausente no App.tsx');
  assert.ok(bootGateIdx > 0, 'BootGate ausente no App.tsx');
  assert.ok(
    inviteCheckIdx < bootGateIdx,
    'Aceite de convite administrativo deve executar antes do BootGate e da Vitrine Publica',
  );
});
