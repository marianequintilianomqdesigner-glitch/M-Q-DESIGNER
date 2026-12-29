import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  getPublicProductionOrigin,
  isPreviewDeploymentHost,
  OFFICIAL_PRODUCTION_ORIGIN,
} from '../../api/_utils/publicAppUrl.ts';
import {
  ensureOfficialLogoInEmailHtml,
  OFFICIAL_LOGO_RELATIVE_PATH,
  renderBrandEmailShell,
  renderLongLinkBlock,
  resolveOfficialLogoUrl,
} from '../../api/_utils/emailBrandTemplate.ts';

const ROOT = process.cwd();

function readProjectFile(relativePath: string): string {
  return readFileSync(join(ROOT, relativePath), 'utf8');
}

const URL_ENV_KEYS = [
  'PUBLIC_APP_URL',
  'APP_URL',
  'SITE_URL',
  'APP_BASE_URL',
  'VERCEL_PROJECT_PRODUCTION_URL',
  'VERCEL_URL',
  'VERCEL_BRANCH_URL',
] as const;

function withUrlEnv(
  overrides: Partial<Record<(typeof URL_ENV_KEYS)[number], string>>,
  run: () => void,
): void {
  const saved = new Map<string, string | undefined>();
  for (const key of URL_ENV_KEYS) {
    saved.set(key, process.env[key]);
    delete process.env[key];
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    run();
  } finally {
    for (const key of URL_ENV_KEYS) {
      const previous = saved.get(key);
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }
  }
}

test('origem publica nunca usa host de preview protegido pelo SSO da Vercel', () => {
  withUrlEnv(
    {
      VERCEL_URL: 'm-q-designer-marianequintilianomqdesigner-glitch.vercel.app',
      VERCEL_BRANCH_URL:
        'm-q-designer-git-main-marianequintilianomqdesigner-glitch.vercel.app',
    },
    () => {
      assert.equal(getPublicProductionOrigin(), OFFICIAL_PRODUCTION_ORIGIN);
      assert.equal(OFFICIAL_PRODUCTION_ORIGIN, 'https://www.marianemqnaildesigner.com.br');
    },
  );

  withUrlEnv(
    {
      PUBLIC_APP_URL:
        'https://m-q-designer-marianequintilianomqdesigner-glitch.vercel.app',
      APP_BASE_URL: 'https://m-abc123-q-designer-team.vercel.app',
      VERCEL_PROJECT_PRODUCTION_URL: 'www.marianemqnaildesigner.com.br',
    },
    () => {
      assert.equal(getPublicProductionOrigin(), 'https://www.marianemqnaildesigner.com.br');
    },
  );

  withUrlEnv(
    { PUBLIC_APP_URL: 'https://www.marianemqnaildesigner.com.br/' },
    () => {
      assert.equal(getPublicProductionOrigin(), 'https://www.marianemqnaildesigner.com.br');
    },
  );

  assert.equal(
    isPreviewDeploymentHost('www.marianemqnaildesigner.com.br'),
    false,
  );
  assert.equal(
    isPreviewDeploymentHost(
      'm-q-designer-marianequintilianomqdesigner-glitch.vercel.app',
    ),
    true,
  );
  assert.equal(
    isPreviewDeploymentHost('m-f3k9x2-q-designer-abc-team.vercel.app'),
    true,
  );
});

test('logo oficial de e-mail e PNG otimizada servida pela producao', () => {
  assert.equal(OFFICIAL_LOGO_RELATIVE_PATH, '/brand/logo-email.png');

  const assetPath = join(ROOT, 'public/brand/logo-email.png');
  const bytes = readFileSync(assetPath);
  assert.ok(bytes.length > 0 && bytes.length < 40960);
  assert.equal(bytes[0], 0x89);
  assert.equal(bytes[1], 0x50);
  assert.equal(bytes[2], 0x4e);
  assert.equal(bytes[3], 0x47);
  assert.ok(statSync(assetPath).size < 40960);

  withUrlEnv({}, () => {
    assert.equal(
      resolveOfficialLogoUrl(
        'https://m-q-designer-marianequintilianomqdesigner-glitch.vercel.app',
      ),
      'https://www.marianemqnaildesigner.com.br/brand/logo-email.png',
    );
  });
});

test('template mestre compacto: logo 56px, card 520px e zero rolagem por link longo', () => {
  const recoveryLink =
    'https://www.marianemqnaildesigner.com.br/auth/redefinir-senha?token_hash=pkce_teste&type=recovery';
  const html = renderBrandEmailShell({
    preheader: 'Redefinição de senha da sua conta',
    categoryLabel: 'Recuperação de acesso',
    headline: 'Redefinição de senha',
    bodyHtml: `<p style="margin:0;font-size:14px;line-height:1.5;">Olá.</p>${renderLongLinkBlock(recoveryLink, 'Link completo de acesso')}`,
    securityNoteHtml:
      'Este link é pessoal, de uso único, e expira em 1 hora.',
  });

  assert.ok(html.includes('/brand/logo-email.png'));
  assert.ok(html.includes('width="56" height="56"'));
  assert.ok(html.includes('max-width:520px'));
  assert.ok(html.includes('word-break:break-all'));
  assert.ok(!html.includes('WhatsApp_Image'));
  assert.ok(!html.includes('&nbsp;'));
  assert.ok(!html.includes('marianequintilianomqdesigner-glitch.vercel.app'));

  const upgraded = ensureOfficialLogoInEmailHtml(
    '<html><body><img src="https://m-q-designer-marianequintilianomqdesigner-glitch.vercel.app/assets/aistudio/WhatsApp_Image_2026-12-06_at_11.19.50_e4321b7e.jpeg" width="88" height="88" /></body></html>',
  );
  assert.ok(upgraded.includes('https://www.marianemqnaildesigner.com.br/brand/logo-email.png'));
  assert.ok(!upgraded.includes('WhatsApp_Image'));
});

test('redefinicao de senha pelo servidor com resposta neutra e trilha de desafio', () => {
  const handlerSrc = readProjectFile('api/_modules/auth/passwordRecovery.ts');
  assert.ok(handlerSrc.includes("type: 'recovery'"));
  assert.ok(handlerSrc.includes('generateLink'));
  assert.ok(handlerSrc.includes('getPublicProductionOrigin'));
  assert.ok(handlerSrc.includes('/auth/redefinir-senha'));
  assert.ok(handlerSrc.includes('?token_hash=${hashedToken}&type=recovery'));
  assert.ok(handlerSrc.includes('password_recovery_challenges'));
  assert.ok(handlerSrc.includes('auth_recovery_request_ip'));
  assert.ok(handlerSrc.includes('auth_recovery_request_email'));
  assert.ok(handlerSrc.includes('auth_recovery_requested'));
  assert.ok(handlerSrc.includes('BLOCKED_ACCOUNT_STATUSES'));
  assert.ok(!handlerSrc.includes('VERCEL_URL'));

  const routerSrc = readProjectFile('api/_modules/auth/router.ts');
  assert.ok(routerSrc.includes('/recovery-request'));
  assert.ok(routerSrc.includes('passwordRecovery.ts'));

  const migrationSrc = readProjectFile(
    'supabase/migrations/20261227190000_password_recovery_challenge_brand_assets.sql',
  );
  assert.ok(migrationSrc.includes('brand-assets'));
  assert.ok(migrationSrc.includes('password_recovery_challenges'));
  assert.ok(migrationSrc.includes('FORCE ROW LEVEL SECURITY'));
  assert.ok(migrationSrc.includes('is_admin_or_owner'));
});

test('telas de login nao geram mais link pela origem da janela nem pelo SSO', () => {
  const clientSrc = readProjectFile('src/components/auth/AuthClientView.tsx');
  assert.ok(clientSrc.includes("'/api/auth/recovery-request'"));
  assert.ok(!clientSrc.includes('resetPasswordForEmail'));

  const adminSrc = readProjectFile(
    'src/components/admin/AdminPortalApp.tsx',
  );
  assert.ok(adminSrc.includes("'/api/auth/recovery-request'"));
  assert.ok(!adminSrc.includes('resetPasswordForEmail'));

  const adminAuthSrc = readProjectFile('server/lib/adminAuth.ts');
  assert.ok(!adminAuthSrc.includes('process.env.VERCEL_URL'));
  assert.ok(adminAuthSrc.includes('getPublicProductionOrigin'));

  const botConfigSrc = readProjectFile('api/_modules/bot/config.ts');
  assert.ok(botConfigSrc.includes('getPublicProductionOrigin'));
  assert.ok(!botConfigSrc.includes('process.env.APP_BASE_URL'));

  const diagnosticsSrc = readProjectFile(
    'api/_modules/bot/diagnostics.ts',
  );
  assert.ok(!diagnosticsSrc.includes('process.env.VERCEL_URL'));
});
