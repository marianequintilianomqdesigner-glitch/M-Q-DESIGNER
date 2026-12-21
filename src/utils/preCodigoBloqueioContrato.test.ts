import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { normalizePreRegisteredClientDbRow } from '../../server/lib/dbMappers';

const rootDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');

function readRepoFile(relativePath: string): string {
  return fs.readFileSync(path.join(rootDir, relativePath), 'utf8');
}

test('TESTE C1: parser trata 403 ACCOUNT_MODERATED e IDENTITY_RESTRICTED sem fail-open', () => {
  const moderationService = readRepoFile('src/services/moderationService.ts');
  // Códigos de moderação forçam allowed=false no parser...
  assert.ok(moderationService.includes("code !== 'ACCOUNT_MODERATED'"));
  assert.ok(moderationService.includes("code !== 'IDENTITY_RESTRICTED'"));
  // ...e a chamada HTTP devolve o payload parseado nesses dois casos,
  // antes de qualquer retorno fail-open por status não-OK.
  assert.ok(moderationService.includes("payload.code === 'ACCOUNT_MODERATED'"));
  assert.ok(
    moderationService.includes("payload.code === 'IDENTITY_RESTRICTED'"),
  );
  const moderatedBranchAt = moderationService.indexOf(
    "payload.code === 'ACCOUNT_MODERATED'",
  );
  const failOpenAt = moderationService.indexOf(
    "if (!res.ok) {\n      return { allowed: true, status: 'ok' };\n    }\n    if (!json",
  );
  assert.ok(moderatedBranchAt > 0);
  assert.ok(failOpenAt > moderatedBranchAt);
  // Campos profissionais do payload 403 são preservados no resultado tipado.
  for (const field of [
    'moderationStatus',
    'restrictionKind',
    'respectfulMessage',
    'remainingDays',
    'violated_clause',
  ]) {
    assert.ok(moderationService.includes(field), `campo ausente: ${field}`);
  }
});

test('TESTE C2: linha de pre-cadastro preserva o codigo legivel PRE-XXXX', () => {
  const row = normalizePreRegisteredClientDbRow({
    id: 'pre-1',
    pre_client_code: 'PRE-1042',
    first_name: 'Camila',
    phone: '69999998888',
    contact_channel: 'whatsapp',
    status: 'pending',
    instagram_handle: null,
    created_at: '2026-12-21T12:00:00Z',
  });
  assert.equal(row.pre_client_code, 'PRE-1042');
  assert.equal(row.first_name, 'Camila');
});

test('TESTE C3: rotas existentes integram as RPCs novas sem criar arquivo-funcao novo', () => {
  const checkIdentity = readRepoFile('serverless/auth/check-identity.ts');
  assert.ok(checkIdentity.includes("'check_client_login_moderation_status'"));
  assert.ok(checkIdentity.includes("'validate_signup_identity_restrictions'"));
  assert.ok(checkIdentity.includes("code: 'ACCOUNT_MODERATED'"));
  assert.ok(checkIdentity.includes("code: 'IDENTITY_RESTRICTED'"));
  assert.ok(checkIdentity.includes('respectful_message'));

  const sendCode = readRepoFile('serverless/auth/send-access-code.ts');
  assert.ok(sendCode.includes("'check_client_login_moderation_status'"));
  assert.ok(sendCode.includes("code: 'ACCOUNT_MODERATED'"));

  const clientSignup = readRepoFile('serverless/client/[action].ts');
  assert.ok(clientSignup.includes("'validate_signup_identity_restrictions'"));
  assert.ok(clientSignup.includes("code: 'IDENTITY_RESTRICTED'"));

  const adminServices = readRepoFile('serverless/admin/services.ts');
  assert.ok(adminServices.includes("'admin_check_preregistration_phone_restriction'"));
  assert.ok(adminServices.includes("'admin_create_pre_registered_client_safe'"));
  assert.ok(adminServices.includes("code: 'PHONE_BLOCKED'"));
  assert.ok(adminServices.includes("code: 'PHONE_BANNED_REQUIRES_CONFIRMATION'"));
  assert.ok(adminServices.includes("title: 'Novo pré-cadastro criado'"));
  assert.ok(
    adminServices.includes('Aguardando migração para conta oficial'),
  );
  assert.ok(
    adminServices.includes(
      'Pré-cadastro será excluído automaticamente após conversão para conta oficial.',
    ),
  );
});

test('TESTE C4: frontend mostra codigo, confirmacao de banido e trata 403 moderado', () => {
  const controls = readRepoFile(
    'src/components/admin/PreRegistrationChannelControls.tsx',
  );
  assert.ok(controls.includes('data-testid="prereg-banned-warning"'));
  assert.ok(controls.includes('data-testid="prereg-banned-confirm-btn"'));
  assert.ok(controls.includes('preClientCode'));
  assert.ok(controls.includes('Deseja realmente criar o pré-cadastro?'));

  const guard = readRepoFile('src/components/auth/ClientFirstLoginGuard.tsx');
  assert.ok(guard.includes("payload.code === 'ACCOUNT_MODERATED'"));

  const confirmPage = readRepoFile('src/pages/ConfirmAccessCodePage.tsx');
  assert.ok(confirmPage.includes("data.code === 'ACCOUNT_MODERATED'"));

  const moderationService = readRepoFile('src/services/moderationService.ts');
  assert.ok(moderationService.includes("payload.code === 'ACCOUNT_MODERATED'"));
  assert.ok(
    moderationService.includes("payload.code === 'IDENTITY_RESTRICTED'"),
  );
});

test('TESTE C5: Vercel continua com no maximo 12 arquivos-funcao diretos em api', () => {
  const entries = fs
    .readdirSync(path.join(rootDir, 'api'), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'));
  const nestedFunctions = fs
    .readdirSync(path.join(rootDir, 'api'), { recursive: true, withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() &&
        entry.name.endsWith('.ts') &&
        !entry.parentPath.includes('_modules') &&
        !entry.parentPath.includes('_utils'),
    );
  assert.ok(entries.length + nestedFunctions.length <= 12);
  assert.ok(nestedFunctions.length <= 12);
});
