import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  OFFICIAL_LOGO_RELATIVE_PATH,
  ensureOfficialLogoInEmailHtml,
} from '../../api/_utils/emailBrandTemplate.ts';
import {
  administratorLabel,
  inferGenderFromName,
  resolveGender,
  roleLabelFor,
} from '../../api/_utils/genderLabels.ts';

const rootDir = path.resolve(
  path.dirname(new URL(import.meta.url).pathname),
  '../..',
);

function readRepoFile(relativePath: string): string {
  return fs.readFileSync(path.join(rootDir, relativePath), 'utf8');
}

const BLOCKED_MESSAGE =
  'Nao e permitido enviar convite de administrador para um e-mail ja cadastrado como cliente. Informe outro e-mail.';

test('Ciclo de vida: migracao declara bloqueio, sync, arquivo 24h e genero', () => {
  const migration = readRepoFile(
    'supabase/migrations/20261221160000_convites_ciclo_vida_genero.sql',
  );
  const fragments = [
    'create or replace function public.infer_gender_from_name',
    'create or replace function public.sync_and_archive_admin_invites',
    'create or replace function public.admin_check_team_invite_email',
    'Cancelado automaticamente por expiracao do prazo',
    BLOCKED_MESSAGE,
    "status in ('pending', 'accepted', 'cancelled', 'revoked', 'expired')",
    "'admin_invites'",
    'blocked_client_email',
    'blocked_pending_duplicate',
    'blocked_accepted_duplicate',
    'existing_team_profile',
    'cancelled_or_expired_only',
    'interval \'24 hours\'',
  ];
  for (const fragment of fragments) {
    assert.ok(migration.includes(fragment), `migracao sem: ${fragment}`);
  }
  assert.ok(migration.includes('invited_gender text'), 'coluna invited_gender ausente');
  assert.ok(migration.includes('archive_record_id'), 'coluna archive_record_id ausente');
});

test('Ciclo de vida: service bloqueia antes de criar e sincroniza no reenvio', () => {
  const service = readRepoFile('api/_modules/admin-invites/service.ts');
  assert.ok(service.includes('BLOCKED_CLIENT_EMAIL_MESSAGE'));
  assert.ok(service.includes("rpc('admin_check_team_invite_email'") || service.includes('admin_check_team_invite_email'));
  assert.ok(service.includes("rpc('sync_and_archive_admin_invites')"));
  assert.ok(service.includes("gender: acceptedGender"));
  assert.ok(service.includes('admin_team_invite_blocked_client_email'));
  // A pre-validacao acontece antes do RPC de criacao no fluxo de create.
  const checkIdx = service.indexOf('checkTeamInviteEmail(actor, input.invitedEmail)');
  const createIdx = service.indexOf("rpc('admin_create_team_invite'");
  assert.ok(checkIdx > -1 && createIdx > checkIdx, 'pre-check deve preceder o create');
});

test('Ciclo de vida: rotas e fila garantem a logo oficial', () => {
  const actionRouter = readRepoFile('serverless/admin/[action].ts');
  assert.ok(actionRouter.includes('admin_invite_check_email'));

  const processQueue = readRepoFile('serverless/push/processQueue.ts');
  assert.ok(processQueue.includes('ensureOfficialLogoInEmailHtml'));

  const botHealth = readRepoFile('api/_utils/botHealth.ts');
  assert.ok(botHealth.includes('renderBrandEmailShell'));

  const services = readRepoFile('serverless/admin/services.ts');
  assert.ok(services.includes("rpc('sync_and_archive_admin_invites')"));

  const backupCron = readRepoFile('api/_modules/backup/backupHandler.ts');
  assert.ok(backupCron.includes("rpc(\n          'sync_and_archive_admin_invites',") || backupCron.includes("'sync_and_archive_admin_invites'"));
});

test('Ciclo de vida: frontend pre-valida e arquiva apos 24h', () => {
  const manager = readRepoFile('src/components/admin/AdminInvitesManager.tsx');
  assert.ok(manager.includes('checkAdminInviteEmail'));
  assert.ok(manager.includes('blocked_pending_duplicate'));
  assert.ok(manager.includes('BLOCKED_CLIENT_INVITE_EMAIL_MESSAGE'));
  assert.ok(manager.includes('archivedAt'));

  const archivesPage = readRepoFile('src/pages/ArchivesPage.tsx');
  assert.ok(archivesPage.includes("'admin_invites'"));

  const teamService = readRepoFile('src/services/adminTeamService.ts');
  assert.ok(teamService.includes("checkEmail: '/api/admin/admin_invite_check_email'"));
});

test('Genero (TS): inferencia, prioridade explicita e rotulos', () => {
  assert.equal(inferGenderFromName('Weslei Silva'), 'M');
  assert.equal(inferGenderFromName('Wesley Santos'), 'M');
  assert.equal(inferGenderFromName('Lucas Pereira'), 'M');
  assert.equal(inferGenderFromName('Mateus Oliveira'), 'M');
  assert.equal(inferGenderFromName('Luan Costa'), 'M');
  assert.equal(inferGenderFromName('Pedro Almeida'), 'M');
  assert.equal(inferGenderFromName('Mariane Quintiliano'), 'F');
  assert.equal(inferGenderFromName('Beatriz Souza'), 'F');
  assert.equal(inferGenderFromName('Lorrana Ribeiro'), 'F');
  assert.equal(inferGenderFromName('Raquel Mendes'), 'F');
  assert.equal(inferGenderFromName('Nicole Ferreira'), 'F');
  // explicito vence inferencia
  assert.equal(resolveGender('M', 'Beatriz Souza'), 'M');
  assert.equal(resolveGender(null, 'Beatriz Souza'), 'F');
  assert.equal(roleLabelFor('owner', 'F'), 'Proprietaria');
  assert.equal(roleLabelFor('owner', 'M'), 'Proprietario');
  assert.equal(administratorLabel('F'), 'Administradora');
  assert.equal(administratorLabel('M'), 'Administrador');
});

test('Logo oficial: template mestre injeta a foto atual em qualquer HTML', () => {
  // E-mails usam a versão PNG otimizada da mesma foto oficial (compatível
  // com Gmail e sem depender de host de preview protegido pelo SSO).
  assert.equal(OFFICIAL_LOGO_RELATIVE_PATH, '/brand/logo-email.png');
  const fragment = '<p>Olá!</p>';
  const wrapped = ensureOfficialLogoInEmailHtml(fragment, { headline: 'Teste' });
  assert.ok(wrapped.includes(OFFICIAL_LOGO_RELATIVE_PATH), 'fragmento sem logo apos wrap');
  assert.ok(wrapped.includes('<!DOCTYPE html>'), 'fragmento nao virou documento');

  const fullDoc =
    '<html><body style="margin:0"><p>Corpo sem logo</p></body></html>';
  const injected = ensureOfficialLogoInEmailHtml(fullDoc);
  assert.ok(injected.includes(OFFICIAL_LOGO_RELATIVE_PATH), 'documento sem logo apos injecao');
  assert.ok(injected.includes('<p>Corpo sem logo</p>'), 'corpo original perdido');

  const already =
    '<html><body><img src="https://m-q-designer.vercel.app' +
    OFFICIAL_LOGO_RELATIVE_PATH +
    '" /></body></html>';
  assert.equal(ensureOfficialLogoInEmailHtml(already), already, 'HTML com logo nao deve mudar');
});
