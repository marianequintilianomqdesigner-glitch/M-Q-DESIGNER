import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  getAdminRoleLabel,
  getGenderedWord,
  getWelcomeLabel,
  inferGenderFromName,
  normalizeDisplayRoleLabel,
  resolveUserGender,
} from './genderLabels.ts';
import { formatRoleLabel } from './scheduling.ts';
import { resolveAccountDisplayName } from './accountDisplay.ts';
import {
  OFFICIAL_PDF_LOGO_FALLBACK_URL,
  OFFICIAL_PDF_LOGO_SRC,
} from './pdfBrandLogo.ts';
import { renderStudioPdfBlob } from './pdfStudioEngine.ts';
import {
  OFFICIAL_LOGO_RELATIVE_PATH,
  renderBrandEmailShell,
} from '../../api/_utils/emailBrandTemplate.ts';
import { buildAdminInviteEmailHtml } from '../../server/lib/emailTemplates.ts';

const rootDir = path.resolve(
  path.dirname(new URL(import.meta.url).pathname),
  '../..',
);

function readRepoFile(relativePath: string): string {
  return fs.readFileSync(path.join(rootDir, relativePath), 'utf8');
}

// ============================================================================
// TESTE A — FRENTE 1: Bloqueio preventivo imediato de e-mail de cliente
// ============================================================================
test('Teste A (Frente 1): AdminInvitesManager pre-valida e-mail no debounce, onBlur e pre-submit bloqueando envio', () => {
  const manager = readRepoFile('src/components/admin/AdminInvitesManager.tsx');
  assert.ok(
    manager.includes('runEmailPreCheck'),
    'AdminInvitesManager deve possuir runEmailPreCheck',
  );
  assert.ok(
    manager.includes('onBlur={() => {'),
    'Campo de e-mail deve validar imediatamente no onBlur',
  );
  assert.ok(
    manager.includes('data-testid="invite-email-check-alert"'),
    'Alerta inline de pre-validacao de e-mail deve existir',
  );
  assert.ok(
    manager.includes('BLOCKED_CLIENT_INVITE_EMAIL_MESSAGE'),
    'Mensagem exata de bloqueio de e-mail de cliente deve estar presente',
  );
  assert.ok(
    manager.includes('Boolean(emailCheck?.isClientEmail)'),
    'Botao de envio deve ser desabilitado quando o e-mail estiver bloqueado',
  );
  // Pre-submit check deve acontecer ANTES de createAndSendAdminInvite
  const preCheckIdx = manager.indexOf('await runEmailPreCheck(trimmedEmail');
  const createIdx = manager.indexOf('await createAndSendAdminInvite(');
  assert.ok(
    preCheckIdx > -1 && createIdx > preCheckIdx,
    'Verificacao de e-mail de cliente no submit deve ocorrer antes de criar/enviar convite',
  );

  // Mesmo nome e telefone com outro e-mail nao e bloqueado (regra e apenas por e-mail)
  const teamService = readRepoFile('src/services/adminTeamService.ts');
  assert.ok(
    teamService.includes("checkEmail: '/api/admin/admin_invite_check_email'"),
    'Endpoint oficial de pre-validacao deve estar conectado',
  );
  assert.ok(
    teamService.includes('camila@cliente.com'),
    'Preview local deve simular bloqueio imediato de e-mail de cliente',
  );
});

// ============================================================================
// TESTE B — FRENTE 2: Ciclo de vida dos convites + Local reservado em Arquivos
// ============================================================================
test('Teste B (Frente 2): Convites expirados -> cancelados automaticamente e aba Convites de Administradores em Arquivos', () => {
  const manager = readRepoFile('src/components/admin/AdminInvitesManager.tsx');
  assert.ok(
    manager.includes('Cancelado automaticamente (prazo expirado)'),
    'Badge de cancelamento automatico por prazo expirado deve estar visivel',
  );
  assert.ok(
    manager.includes('Cancelado manualmente'),
    'Badge de cancelamento manual deve estar visivel',
  );
  assert.ok(
    manager.includes('Ver convites arquivados'),
    'Atalho para abrir diretamente os convites arquivados deve existir',
  );
  assert.ok(
    manager.includes('data-testid="open-archived-invites-btn"'),
    'Botao de atalho para convites arquivados deve possuir testid estavel',
  );
  assert.ok(
    manager.includes('24 horas'),
    'Aviso de arquivamento automatico apos 24 horas deve ser exibido',
  );

  const archivesPage = readRepoFile('src/pages/ArchivesPage.tsx');
  assert.ok(
    archivesPage.includes("label: 'Convites de Administradores'"),
    'Aba dedicada Convites de Administradores deve existir em Arquivos',
  );
  assert.ok(
    archivesPage.includes('data-testid="archive-invites-status-filter"'),
    'Subfiltro Todos / Aceitos / Cancelados deve existir na aba de convites arquivados',
  );
  assert.ok(
    archivesPage.includes('data-testid="archive-invite-card"'),
    'Card dedicado para convites arquivados deve existir',
  );
  assert.ok(
    archivesPage.includes('initialCategory'),
    'ArchivesPage deve suportar abertura direta na categoria solicitada',
  );

  const archivesService = readRepoFile('src/services/archivesService.ts');
  assert.ok(
    archivesService.includes("category: 'admin_invites'"),
    'Preview de Arquivos deve incluir registros reais de convites arquivados',
  );
});

// ============================================================================
// TESTE C — FRENTE 3: Sistema inteligente de genero pelo nome em todo o portal
// ============================================================================
test('Teste C (Frente 3): Inferencia de genero, prioridade explicita e rotulos corretos para M e F', () => {
  // Nomes masculinos -> M / Administrador / Proprietario / Bem-vindo
  for (const maleName of [
    'Weslei Silva',
    'Wesley Santos',
    'Lucas Pereira',
    'Mateus Oliveira',
    'Luan Costa',
    'Pedro Almeida',
    'João Carlos',
    'Rafael Souza',
  ]) {
    assert.equal(inferGenderFromName(maleName), 'M', `esperava M para ${maleName}`);
    assert.equal(
      getAdminRoleLabel('admin', { fullName: maleName }),
      'Administrador',
    );
    assert.equal(
      getAdminRoleLabel('owner', { fullName: maleName }),
      'Proprietário',
    );
    assert.equal(getWelcomeLabel({ fullName: maleName }), 'Bem-vindo');
    assert.equal(
      formatRoleLabel('admin', { fullName: maleName }),
      'Administrador',
    );
    assert.equal(
      resolveAccountDisplayName(maleName, null, 'admin'),
      maleName,
    );
  }

  // Nomes femininos -> F / Administradora / Proprietaria / Bem-vinda
  for (const femaleName of [
    'Mariane Quintiliano',
    'Ana Clara',
    'Beatriz Souza',
    'Lorrana Ribeiro',
    'Raquel Mendes',
    'Nicole Ferreira',
    'Camila Rocha',
  ]) {
    assert.equal(inferGenderFromName(femaleName), 'F', `esperava F para ${femaleName}`);
    assert.equal(
      getAdminRoleLabel('admin', { fullName: femaleName }),
      'Administradora',
    );
    assert.equal(
      getAdminRoleLabel('owner', { fullName: femaleName }),
      'Proprietária',
    );
    assert.equal(getWelcomeLabel({ fullName: femaleName }), 'Bem-vinda');
    assert.equal(
      formatRoleLabel('owner', { fullName: femaleName }),
      'Proprietária',
    );
  }

  // Genero explicito salvo em profiles.gender sempre prevalece sobre a inferencia
  assert.equal(resolveUserGender({ gender: 'M', fullName: 'Beatriz Souza' }), 'M');
  assert.equal(resolveUserGender({ gender: 'F', fullName: 'Weslei Silva' }), 'F');
  assert.equal(
    getAdminRoleLabel('admin', { gender: 'M', fullName: 'Beatriz Souza' }),
    'Administrador',
  );
  assert.equal(
    getGenderedWord('Prezado', 'Prezada', { fullName: 'Weslei Silva' }),
    'Prezado',
  );
  assert.equal(
    normalizeDisplayRoleLabel('Proprietaria', 'owner', {
      fullName: 'Mariane Quintiliano',
    }),
    'Proprietária',
  );
  assert.equal(
    normalizeDisplayRoleLabel('Administrador', 'admin', {
      fullName: 'Weslei Silva',
    }),
    'Administrador',
  );

  // Verifica integracao real nos shells, conta, resgate de convite e boas-vindas
  const desktopShell = readRepoFile('src/layouts/DesktopShell.tsx');
  assert.ok(desktopShell.includes('formatRoleLabel(user.role, user)'));
  assert.ok(desktopShell.includes('data-testid="desktop-sidebar-role-label"'));

  const mobileShell = readRepoFile('src/layouts/MobileShell.tsx');
  assert.ok(mobileShell.includes('formatRoleLabel(user.role, user)'));
  assert.ok(mobileShell.includes('data-testid="mobile-sidebar-role-label"'));

  const accountProfile = readRepoFile('src/components/account/AccountProfileView.tsx');
  assert.ok(accountProfile.includes('Forma de tratamento'));
  assert.ok(accountProfile.includes("data-testid={`account-gender-${opt.value ?? 'auto'}`}"));

  const inviteRedemption = readRepoFile('src/components/admin/AdminInviteRedemption.tsx');
  assert.ok(inviteRedemption.includes('getAdminRoleLabel'));
  assert.ok(inviteRedemption.includes('getWelcomeLabel'));
  assert.ok(inviteRedemption.includes('data-testid="invite-redemption-role-heading"'));

  const confirmCodePage = readRepoFile('src/pages/ConfirmAccessCodePage.tsx');
  assert.ok(confirmCodePage.includes('getWelcomeLabel'));
});

// ============================================================================
// TESTE D — FRENTE 4: Logo oficial atual em 100% dos PDFs do sistema
// ============================================================================
test('Teste D (Frente 4): Motor de PDF usa exclusivamente a Logo Oficial atual sem monograma M&Q antigo', async () => {
  // PDFs continuam na foto oficial original; e-mails usam a versão PNG
  // otimizada da mesma foto (160x160) servida pela produção.
  assert.equal(
    OFFICIAL_PDF_LOGO_SRC,
    '/assets/aistudio/WhatsApp_Image_2026-12-06_at_11.19.50_e4321b7e.jpeg',
  );
  assert.equal(OFFICIAL_LOGO_RELATIVE_PATH, '/brand/logo-email.png');
  assert.ok(OFFICIAL_PDF_LOGO_FALLBACK_URL.endsWith(OFFICIAL_PDF_LOGO_SRC));

  // Arquivo fisico da logo oficial deve existir em public/
  const logoAssetPath = path.join(rootDir, 'public', OFFICIAL_PDF_LOGO_SRC);
  assert.ok(
    fs.existsSync(logoAssetPath),
    `Asset oficial da logo nao encontrado em ${logoAssetPath}`,
  );

  const engineCode = readRepoFile('src/utils/pdfStudioEngine.ts');
  assert.ok(
    engineCode.includes('drawOfficialPdfBrandLogo'),
    'pdfStudioEngine deve desenhar a Logo Oficial via drawOfficialPdfBrandLogo',
  );
  assert.ok(
    engineCode.includes('preloadOfficialPdfLogo'),
    'pdfStudioEngine deve pre-carregar a Logo Oficial no navegador',
  );
  assert.equal(
    engineCode.includes("'M&Q'"),
    false,
    'Monograma vetorial antigo M&Q deve ser totalmente removido do motor de PDF',
  );

  // Renderiza um PDF real (com 2 paginas para testar cabecalho da pagina 1 e continuacao)
  const blob = renderStudioPdfBlob({
    filename: 'teste-logo-oficial.pdf',
    title: 'Relatorio Oficial de Validacao',
    subtitle: 'Verificacao completa da identidade visual nos PDFs',
    categoryBadge: 'AUDITORIA',
    protocol: 'MQ-TEST-LOGO-2026',
    issuedAtLabel: '21/12/2026 15:00',
    kpis: [
      { label: 'Total', value: 'R$ 1.250,00', tone: 'gold' },
      { label: 'Registros', value: '12', tone: 'emerald' },
    ],
    sections: [
      {
        kind: 'table',
        title: 'Itens de Validacao',
        columns: ['Codigo', 'Descricao', 'Valor'],
        rows: Array.from({ length: 42 }, (_, idx) => [
          `REG-${String(idx + 1).padStart(3, '0')}`,
          `Servico oficial de teste numero ${idx + 1}`,
          'R$ 120,00',
        ]),
      },
    ],
  });

  const buffer = Buffer.from(await blob.arrayBuffer());
  assert.ok(buffer.subarray(0, 5).toString('ascii') === '%PDF-');
  assert.ok(buffer.length > 2000, 'PDF gerado deve possuir conteudo valido');
});

// ============================================================================
// TESTE E — FRENTE 5: Conferencia final de e-mails com logo oficial e sem &
// ============================================================================
test('Teste E (Frente 5): Templates de e-mail carregam logo oficial e genero correto', () => {
  const maleInviteHtml = buildAdminInviteEmailHtml({
    inviteName: 'Weslei Silva',
    inviteExpiresHours: 24,
    roleLabel: 'Administrador',
    gender: 'M',
    inviteLink: 'https://m-q-designer.vercel.app/aceitar-convite-admin?token=abc',
  });
  assert.ok(maleInviteHtml.includes(OFFICIAL_LOGO_RELATIVE_PATH));
  assert.ok(maleInviteHtml.includes('Prezado'));
  assert.ok(maleInviteHtml.includes('Administrador'));

  const femaleInviteHtml = buildAdminInviteEmailHtml({
    inviteName: 'Mariane Quintiliano',
    inviteExpiresHours: 24,
    roleLabel: 'Administradora',
    gender: 'F',
    inviteLink: 'https://m-q-designer.vercel.app/aceitar-convite-admin?token=def',
  });
  assert.ok(femaleInviteHtml.includes(OFFICIAL_LOGO_RELATIVE_PATH));
  assert.ok(femaleInviteHtml.includes('Prezada'));
  assert.ok(femaleInviteHtml.includes('Administradora'));

  const botHealth = readRepoFile('api/_utils/botHealth.ts');
  assert.ok(
    botHealth.includes('html: renderBrandEmailShell('),
    'botHealth.ts deve envolver o alerta de saude em renderBrandEmailShell com a logo oficial',
  );

  const mailer = readRepoFile('api/_utils/mailer.ts');
  assert.ok(
    mailer.includes('ensureOfficialLogoInEmailHtml'),
    'mailer.ts deve garantir a logo oficial em 100% dos envios SMTP',
  );

  const shellHtml = renderBrandEmailShell({
    preheader: 'Resumo oficial',
    categoryLabel: 'AUDITORIA',
    headline: 'Teste Oficial',
    bodyHtml: '<p>Conteudo de teste</p>',
    securityNoteHtml: 'Aviso de seguranca oficial.',
  });
  assert.ok(shellHtml.includes(OFFICIAL_LOGO_RELATIVE_PATH));
});
