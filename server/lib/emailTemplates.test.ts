import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildAdmin2faEmailHtml,
  buildAdminInviteEmailHtml,
  buildSecurityAlertEmailHtml,
  buildSupabaseSmtpTemplates,
  DEFAULT_PRODUCTION_APP_URL,
  OFFICIAL_LOGO_RELATIVE_PATH,
} from './emailTemplates.ts';

function assertHealthyBrandHtml(html: string, label: string): void {
  // Identidade visual oficial compacta (fundo #141414, card #1C1C1C com
  // borda #332B18, dourado #D4AF55, largura máxima de 520px) e logo circular
  assert.ok(
    html.includes('#141414') &&
      html.includes('#1C1C1C') &&
      html.includes('#332B18') &&
      html.includes('#D4AF55') &&
      html.includes('max-width:520px'),
    `${label}: paleta oficial M&Q ausente`,
  );
  assert.ok(
    html.includes(OFFICIAL_LOGO_RELATIVE_PATH),
    `${label}: URL da logo oficial M&Q ausente`,
  );

  // Nunca permite erro de tag quebrada (como o bug "Criar nova senha</ a>")
  assert.equal(/<\/\s+a>/i.test(html), false, `${label}: tag </ a> quebrada detectada`);
  assert.equal(/<\s+a\b/i.test(html), false, `${label}: tag < a quebrada detectada`);

  // Garante fechamento íntegro de âncoras e tabelas
  const openAnchors = (html.match(/<a\b/gi) ?? []).length;
  const closeAnchors = (html.match(/<\/a>/gi) ?? []).length;
  assert.equal(openAnchors, closeAnchors, `${label}: tags <a> desbalanceadas`);

  const openTables = (html.match(/<table\b/gi) ?? []).length;
  const closeTables = (html.match(/<\/table>/gi) ?? []).length;
  assert.equal(openTables, closeTables, `${label}: tags <table> desbalanceadas`);
}

test('todos os 6 templates SMTP do Supabase possuem logo, paleta M&Q, rotas /auth/* e HTML íntegro', () => {
  const templates = buildSupabaseSmtpTemplates(DEFAULT_PRODUCTION_APP_URL);
  assert.equal(templates.length, 6);

  for (const tpl of templates) {
    assertHealthyBrandHtml(tpl.html, tpl.id);
    if (tpl.id !== 'reauthentication') {
      assert.ok(
        tpl.html.includes(`{{ .SiteURL }}${tpl.destinationRoute}?token_hash={{ .TokenHash }}`),
        `${tpl.id}: link seguro para ${tpl.destinationRoute} ausente`,
      );
    }
  }

  const resetTpl = templates.find((item) => item.id === 'reset-password');
  assert.ok(resetTpl);
  assert.ok(resetTpl.html.includes('>Criar nova senha</a>'));
});

test('templates Gmail SMTP (2FA admin, convite admin e alerta de segurança) escapam XSS e usam logo oficial', () => {
  const html2fa = buildAdmin2faEmailHtml({
    accessTimestamp: '07/12/2026 15:00:00',
    loginCode: '482910',
    baseUrl: 'https://www.marianemqnaildesigner.com.br',
  });
  assertHealthyBrandHtml(html2fa, 'admin-2fa');
  assert.ok(html2fa.includes('482910'));

  const htmlInvite = buildAdminInviteEmailHtml({
    inviteName: '<script>alert(1)</script>Ana',
    inviteExpiresHours: 24,
    inviteLink: 'https://www.marianemqnaildesigner.com.br/gestao-mq-privado/aceitar-convite?token=abc',
    baseUrl: 'https://www.marianemqnaildesigner.com.br',
  });
  assertHealthyBrandHtml(htmlInvite, 'admin-invite');
  assert.equal(htmlInvite.includes('<script>'), false);
  assert.ok(htmlInvite.includes('&lt;script&gt;'));

  const htmlAlert = buildSecurityAlertEmailHtml({
    fullName: 'Mariane <b>Quintiliano</b>',
    actionTitle: 'Senha alterada com sucesso',
    actionSummary: 'Sua senha administrativa foi redefinida.',
    timestamp: '07/12/2026 15:10:00',
    accountScope: 'admin',
    baseUrl: 'https://www.marianemqnaildesigner.com.br',
  });
  assertHealthyBrandHtml(htmlAlert, 'security-alert');
  assert.equal(htmlAlert.includes('<b>Quintiliano</b>'), false);
  assert.ok(htmlAlert.includes('ALERTA DE SEGURANÇA · ADMINISTRATIVO'));
});
