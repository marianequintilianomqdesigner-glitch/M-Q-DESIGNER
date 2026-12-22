import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  ADMIN_PERMISSION_KEYS,
  ALL_ADMIN_PERMISSIONS,
  canManageTeam,
  effectiveAdminAccessLevel,
  effectiveAdminPermissions,
  normalizeAdminPermissions,
} from '../types/adminPermissions';
import { getSlotsForRole } from '../routes/slots';

const rootDir = path.resolve(
  path.dirname(new URL(import.meta.url).pathname),
  '../..',
);

function readRepoFile(relativePath: string): string {
  return fs.readFileSync(path.join(rootDir, relativePath), 'utf8');
}

test('RBAC unitario: normalize, nivel efetivo e gestao de equipe', () => {
  assert.equal(ADMIN_PERMISSION_KEYS.length, 11);
  assert.deepEqual(
    normalizeAdminPermissions('full', null),
    ALL_ADMIN_PERMISSIONS,
  );
  assert.deepEqual(
    normalizeAdminPermissions('owner', {}),
    ALL_ADMIN_PERMISSIONS,
  );
  const custom = normalizeAdminPermissions('custom', {
    dashboard: true,
    finance_cash: false,
    chave_inventada: true,
  });
  assert.equal(custom.dashboard, true);
  assert.equal(custom.finance_cash, false);
  assert.equal(
    (custom as Record<string, unknown>).chave_inventada,
    undefined,
  );

  // Admin legado sem nivel gravado vira acesso total.
  assert.equal(effectiveAdminAccessLevel('admin', null), 'full');
  assert.equal(effectiveAdminAccessLevel('owner', 'custom'), 'owner');
  assert.equal(effectiveAdminAccessLevel('client', 'full'), null);
  assert.deepEqual(
    effectiveAdminPermissions('admin', null, null),
    ALL_ADMIN_PERMISSIONS,
  );
  assert.deepEqual(
    effectiveAdminPermissions('client', 'full', null).dashboard,
    false,
  );

  assert.equal(canManageTeam('owner', 'custom', {}), true);
  assert.equal(canManageTeam('admin', 'full', null), true);
  assert.equal(
    canManageTeam('admin', 'custom', { settings_team: true }),
    true,
  );
  assert.equal(
    canManageTeam('admin', 'custom', { settings_team: false }),
    false,
  );
  assert.equal(canManageTeam('client', 'full', null), false);
});

test('RBAC unitario: slots filtrados por modulo para admin personalizado', () => {
  const ownerSlots = getSlotsForRole('owner');
  const adminLegacy = getSlotsForRole('admin');
  assert.equal(ownerSlots.length, adminLegacy.length + 1);
  assert.ok(adminLegacy.some((slot) => slot.id === 'admin-dashboard'));
  assert.ok(!adminLegacy.some((slot) => slot.id === 'admin-equipe'));
  assert.ok(ownerSlots.some((slot) => slot.id === 'admin-equipe'));

  const dashboardOnly = getSlotsForRole('admin', {
    accessLevel: 'custom',
    permissions: { dashboard: true },
  }).map((slot) => slot.id);
  assert.ok(dashboardOnly.includes('admin-dashboard'));
  assert.ok(!dashboardOnly.includes('admin-agenda'));
  assert.ok(!dashboardOnly.includes('admin-caixa'));
  assert.ok(!dashboardOnly.includes('admin-equipe'));
  assert.ok(!dashboardOnly.includes('notificacoes'));
  // Telas sem modulo mapeado permanecem visiveis.
  assert.ok(dashboardOnly.includes('mensagens'));
  assert.ok(dashboardOnly.includes('perfil'));

  const teamManager = getSlotsForRole('admin', {
    accessLevel: 'custom',
    permissions: { dashboard: true, settings_team: true },
  }).map((slot) => slot.id);
  assert.ok(teamManager.includes('admin-equipe'));
});

test('Contrato SQL: convites reutilizam admin_invitations com codigo ADM e 6 RPCs', () => {
  const migration = readRepoFile(
    'supabase/migrations/20261221150000_convites_admin_rbac.sql',
  );
  for (const fragment of [
    'admin_invite_code_seq',
    "'ADM-'",
    'create or replace function public.admin_create_team_invite',
    'create or replace function public.admin_list_team_and_invites_fast',
    'create or replace function public.admin_update_invite_or_admin_permissions',
    'create or replace function public.admin_revoke_team_invite',
    'create or replace function public.admin_set_team_member_status',
    'create or replace function public.public_validate_admin_invite_token',
    'create or replace function public.normalize_admin_permissions',
    'create or replace function public.admin_has_permission',
    "'entity_type', q.related_entity_type",
    "'entity_id', q.related_entity_id",
    "'admin_access_level'",
    "'admin_permissions'",
    'já pertence a uma conta de cliente',
    'notificacoes',
    'notify pgrst',
  ]) {
    assert.ok(migration.includes(fragment), `migracao sem: ${fragment}`);
  }
  // Nenhuma tabela paralela nova de convites.
  assert.ok(
    !migration.includes('create table if not exists public.admin_invites'),
  );
  // Proprietaria blindada em codigo SQL.
  assert.ok(migration.includes('O acesso dela é sempre total e blindado'));
});

test('Contrato backend: actions oficiais, aceite sem CPF e fallback por e-mail', () => {
  const service = readRepoFile('api/_modules/admin-invites/service.ts');
  const handlers = readRepoFile('api/_modules/admin-invites/handlers.ts');
  const router = readRepoFile('serverless/admin/[action].ts');

  assert.ok(service.includes("rpc('admin_create_team_invite'"));
  assert.ok(service.includes('public_validate_admin_invite_token'));
  assert.ok(service.includes('email_confirm: true'));
  assert.ok(!service.includes('email_confirm: false'));
  assert.ok(service.includes("role: 'admin'"));
  assert.ok(service.includes('admin_access_level: level'));
  assert.ok(service.includes("status: 'accepted'"));
  assert.ok(service.includes('já pertence a uma conta de cliente'));
  assert.ok(service.includes('sendAdminInviteEmail'));
  assert.ok(service.includes("event_type: 'admin_invite_accepted'"));
  // Aceite nunca exige CPF igual ao do convite.
  assert.ok(!service.includes('isValidCpf'));

  assert.ok(handlers.includes('admin_invite_create_and_send'));
  assert.ok(handlers.includes('guardTeamActor'));
  assert.ok(handlers.includes('canManageTeam'));

  for (const segment of [
    'admin_invite_create_and_send',
    'admin_invite_resend',
    'admin_invite_revoke',
    'admin_team_list',
    'admin_team_update_permissions',
    'admin_team_toggle_status',
    'admin_invite_validate',
    'admin_invite_accept',
    "'create-invite': adminInviteCreateAndSendHandler",
    "'accept-invite': adminInviteAcceptHandler",
  ]) {
    assert.ok(router.includes(segment), `rota ausente: ${segment}`);
  }
});

test('Contrato frontend: gerenciador RBAC e aceite por link direto', () => {
  const manager = readRepoFile('src/components/admin/AdminInvitesManager.tsx');
  const redemption = readRepoFile(
    'src/components/admin/AdminInviteRedemption.tsx',
  );
  const app = readRepoFile('src/App.tsx');
  const slots = readRepoFile('src/routes/slots.ts');

  for (const fragment of [
    '/api/admin/admin_invite_create_and_send',
    '/api/admin/admin_invite_resend',
    '/api/admin/admin_invite_revoke',
    '/api/admin/admin_team_list',
    '/api/admin/admin_team_update_permissions',
    '/api/admin/admin_team_toggle_status',
    'Copiar link direto',
    'Acesso total',
    'Editar permissões',
    'Desativar',
  ]) {
    assert.ok(manager.includes(fragment), `manager sem: ${fragment}`);
  }
  // Sem campo de CPF obrigatorio no novo fluxo de convite.
  assert.ok(!manager.includes('Informe o CPF'));

  for (const fragment of [
    '/api/admin/admin_invite_validate',
    '/api/admin/admin_invite_accept',
    'Ativar conta administrativa',
    'Nenhum CPF é necessário',
  ]) {
    assert.ok(redemption.includes(fragment), `redemption sem: ${fragment}`);
  }
  assert.ok(!redemption.includes('Confirme o e-mail enviado'));

  assert.ok(app.includes('admin_access_level'));
  assert.ok(slots.includes('SLOT_PERMISSION_MAP'));
  assert.ok(slots.includes('settings_team'));
});
