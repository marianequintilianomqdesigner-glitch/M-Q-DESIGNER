import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  canViewCopyrightContract,
  COPYRIGHT_CONTRACT_AMOUNT_BRL,
  COPYRIGHT_CONTRACT_CLAUSES,
  COPYRIGHT_CONTRACT_CODE,
  COPYRIGHT_CONTRACT_DATE_LONG,
  COPYRIGHT_CONTRACT_DEVELOPER_ADDRESS,
  COPYRIGHT_CONTRACT_DEVELOPER_CPF,
  COPYRIGHT_CONTRACT_DEVELOPER_MARITAL_STATUS,
  COPYRIGHT_CONTRACT_DEVELOPER_NAME,
  COPYRIGHT_CONTRACT_DEVELOPER_USER_ID,
  COPYRIGHT_CONTRACT_FORUM_CITY,
  COPYRIGHT_CONTRACT_OWNER_ADDRESS,
  COPYRIGHT_CONTRACT_OWNER_CPF,
  COPYRIGHT_CONTRACT_OWNER_NAME,
  COPYRIGHT_CONTRACT_OWNER_PROTECTED_EMAIL,
  COPYRIGHT_CONTRACT_OWNER_USER_ID,
  COPYRIGHT_CONTRACT_PAYMENT_TERMS,
  COPYRIGHT_CONTRACT_SUPPORT_MONTHS,
  COPYRIGHT_CONTRACT_TITLE,
  formatCopyrightSignatureDateTime,
  normalizeCopyrightContractPayload,
  resolveCopyrightContractPartyForUser,
} from './copyrightContract.js';
import {
  assertContractReadyForPdf,
  buildCopyrightContractPdfDocument,
  COPYRIGHT_CONTRACT_PDF_FILENAME,
} from './generateCopyrightContractPdf.js';

const ROOT = process.cwd();

function readProjectFile(relativePath: string): string {
  return readFileSync(join(ROOT, relativePath), 'utf8');
}

const VALID_SAMPLE_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

// ============================================================================
// TESTE A — Visibilidade e Isolamento Estrito (Mariane + Weslei ativo apenas)
// ============================================================================
test('Teste A.1: Apenas Mariane (owner) e Weslei (developer ativo) enxergam a aba; outros admins, Weslei desativado e clientes são bloqueados', () => {
  // Mariane por UUID / role / CPF / e-mail protegido / flag de boot
  assert.equal(
    resolveCopyrightContractPartyForUser({
      id: COPYRIGHT_CONTRACT_OWNER_USER_ID,
      role: 'owner',
      isActive: true,
      accountStatus: 'active',
    }),
    'owner',
  );
  assert.equal(
    resolveCopyrightContractPartyForUser({
      id: 'any-owner-id',
      role: 'admin',
      cpf: '052.084.822-58',
      isActive: true,
    }),
    'owner',
  );
  assert.equal(
    resolveCopyrightContractPartyForUser({
      id: 'any-owner-email-id',
      role: 'admin',
      email: 'marianequintilianomqdesigner@gmail.com',
      isActive: true,
    }),
    'owner',
  );

  // Weslei por UUID / CPF / nome normalizado
  assert.equal(
    resolveCopyrightContractPartyForUser({
      id: COPYRIGHT_CONTRACT_DEVELOPER_USER_ID,
      role: 'admin',
      isActive: true,
      accountStatus: 'active',
    }),
    'developer',
  );
  assert.equal(
    resolveCopyrightContractPartyForUser({
      id: 'other-id',
      role: 'admin',
      cpf: '059.862.851-74',
      isActive: true,
    }),
    'developer',
  );
  assert.equal(
    resolveCopyrightContractPartyForUser({
      id: 'other-id',
      role: 'admin',
      fullName: 'Weslei Alves Santos',
      isActive: true,
    }),
    'developer',
  );

  // Weslei desativado / suspenso -> bloqueado
  assert.equal(
    canViewCopyrightContract({
      id: COPYRIGHT_CONTRACT_DEVELOPER_USER_ID,
      role: 'admin',
      cpf: '059.862.851-74',
      isActive: false,
    }),
    false,
  );
  assert.equal(
    canViewCopyrightContract({
      id: COPYRIGHT_CONTRACT_DEVELOPER_USER_ID,
      role: 'admin',
      isActive: true,
      accountStatus: 'suspended',
    }),
    false,
  );

  // Boot negando explicitamente -> bloqueado
  assert.equal(
    canViewCopyrightContract({
      id: COPYRIGHT_CONTRACT_DEVELOPER_USER_ID,
      role: 'admin',
      isActive: true,
      canViewCopyrightContract: false,
    }),
    false,
  );

  // Outro administrador convidado -> bloqueado
  assert.equal(
    canViewCopyrightContract({
      id: '99999999-8888-7777-6666-555555555555',
      role: 'admin',
      fullName: 'Assistente Convidada',
      cpf: '111.222.333-44',
      email: 'assistente@estudio.com',
      isActive: true,
      accountStatus: 'active',
    }),
    false,
  );

  // Cliente comum (mesmo com CPF ou e-mail igual) -> bloqueado
  assert.equal(
    canViewCopyrightContract({
      id: COPYRIGHT_CONTRACT_OWNER_USER_ID,
      role: 'client',
      cpf: COPYRIGHT_CONTRACT_OWNER_CPF,
      email: COPYRIGHT_CONTRACT_OWNER_PROTECTED_EMAIL,
      isActive: true,
    }),
    false,
  );
  assert.equal(
    canViewCopyrightContract({
      id: COPYRIGHT_CONTRACT_DEVELOPER_USER_ID,
      role: 'client',
      cpf: COPYRIGHT_CONTRACT_DEVELOPER_CPF,
      fullName: COPYRIGHT_CONTRACT_DEVELOPER_NAME,
      isActive: true,
    }),
    false,
  );
});

test('Teste A.2: AdminSettingsHub oculta a aba e redireciona para conta se não autorizado; Portal do Cliente e boot de cliente têm ZERO referência', () => {
  const settingsHubSrc = readProjectFile('src/components/admin/AdminSettingsHub.tsx');
  const appSrc = readProjectFile('src/App.tsx');
  const clientPortalDir = join(ROOT, 'src', 'components', 'client');

  assert.ok(settingsHubSrc.includes('canViewCopyrightContract(user)'));
  assert.ok(
    settingsHubSrc.includes(
      "if (activeTab === 'direitos_autorais' && !canAccessCopyrightContract)",
    ),
  );
  assert.ok(appSrc.includes('can_view_copyright_contract'));
  assert.ok(appSrc.includes('copyright_contract_party'));

  const clientFiles = readdirSync(clientPortalDir).filter((name) =>
    name.endsWith('.tsx') || name.endsWith('.ts'),
  );
  for (const file of clientFiles) {
    const src = readProjectFile(join('src/components/client', file));
    for (const forbidden of [
      'CopyrightContract',
      'direitos_autorais',
      'CRT-MQ-2026-0001',
      'Direitos Autorais',
    ]) {
      assert.equal(
        src.includes(forbidden),
        false,
        `Arquivo do portal do cliente ${file} não pode conter ${forbidden}`,
      );
    }
  }
});

// ============================================================================
// TESTE B — Ciclo Completo: 0/2 -> 1/2 -> 2/2 + Trava de PDF + Logo Oficial
// ============================================================================
test('Teste B.1: Estados pending_signatures (0/2), partially_signed (1/2) e fully_signed (2/2) controlam Assinar e PDF com rigor absoluto', () => {
  // Estado 1: 0 de 2 (pending_signatures)
  const pending = normalizeCopyrightContractPayload(
    {
      ok: true,
      authorized: true,
      viewer_party: 'owner',
      status: 'pending_signatures',
      can_sign_now: true,
      viewer_already_signed: false,
      other_party_signed: false,
      can_download_pdf: false,
      contract_id: 'c-0001',
      contract_code: COPYRIGHT_CONTRACT_CODE,
      owner_signed_at: null,
      developer_signed_at: null,
      contract: {
        owner_cpf: COPYRIGHT_CONTRACT_OWNER_CPF,
        developer_cpf: COPYRIGHT_CONTRACT_DEVELOPER_CPF,
        canonical_text_hash_sha256: 'abc123canonical',
      },
    },
    'owner',
  );
  assert.equal(pending.status, 'pending_signatures');
  assert.equal(pending.canSignNow, true);
  assert.equal(pending.canDownloadPdf, false);
  assert.equal(pending.bothSigned, false);
  assert.throws(
    () => assertContractReadyForPdf(pending),
    /duas partes/i,
    'PDF deve ser recusado em pending_signatures',
  );

  // Estado 2: 1 de 2 (partially_signed) — Mariane assinou, Weslei pendente
  const partialOwnerView = normalizeCopyrightContractPayload(
    {
      ok: true,
      authorized: true,
      viewer_party: 'owner',
      status: 'partially_signed',
      can_sign_now: false,
      viewer_already_signed: true,
      other_party_signed: false,
      can_download_pdf: false,
      contract_id: 'c-0001',
      contract_code: COPYRIGHT_CONTRACT_CODE,
      owner_signed_at: '2026-12-26T17:45:00.000Z',
      owner_signature_data_url: VALID_SAMPLE_PNG,
      developer_signed_at: null,
      contract: {
        owner_signature_ip: '177.200.14.82',
        owner_signature_hash_sha256: 'hash-owner-1234567890abcdef',
      },
    },
    'owner',
  );
  assert.equal(partialOwnerView.status, 'partially_signed');
  assert.equal(partialOwnerView.canSignNow, false);
  assert.equal(partialOwnerView.canDownloadPdf, false);
  assert.equal(partialOwnerView.ownerSignatureIp, '177.200.14.82');
  assert.throws(
    () => assertContractReadyForPdf(partialOwnerView),
    /duas partes/i,
    'PDF deve permanecer bloqueado em partially_signed',
  );

  // Mesmo estado 1/2 visto pelo Desenvolvedor (Weslei ainda pode assinar)
  const partialDevView = normalizeCopyrightContractPayload(
    {
      ok: true,
      authorized: true,
      viewer_party: 'developer',
      status: 'partially_signed',
      can_sign_now: true,
      viewer_already_signed: false,
      other_party_signed: true,
      can_download_pdf: false,
      contract_id: 'c-0001',
      contract_code: COPYRIGHT_CONTRACT_CODE,
      owner_signed_at: '2026-12-26T17:45:00.000Z',
      owner_signature_data_url: VALID_SAMPLE_PNG,
      developer_signed_at: null,
    },
    'developer',
  );
  assert.equal(partialDevView.status, 'partially_signed');
  assert.equal(partialDevView.canSignNow, true);
  assert.equal(partialDevView.canDownloadPdf, false);

  // Estado 3: 2 de 2 (fully_signed) — ambas assinaram
  const fullySigned = normalizeCopyrightContractPayload(
    {
      ok: true,
      authorized: true,
      viewer_party: 'developer',
      status: 'fully_signed',
      can_sign_now: false,
      viewer_already_signed: true,
      other_party_signed: true,
      can_download_pdf: true,
      contract_id: 'c-0001',
      contract_code: COPYRIGHT_CONTRACT_CODE,
      owner_signed_at: '2026-12-26T17:45:00.000Z',
      developer_signed_at: '2026-12-26T18:05:00.000Z',
      owner_signature_data_url: VALID_SAMPLE_PNG,
      developer_signature_data_url: VALID_SAMPLE_PNG,
      contract: {
        canonical_text_hash_sha256: 'canonical-hash-0001',
        final_document_hash_sha256: 'final-sealed-hash-9999',
        owner_signature_ip: '177.200.14.82',
        owner_signature_hash_sha256: 'owner-sig-hash-111122223333',
        developer_signature_ip: '177.200.14.95',
        developer_signature_hash_sha256: 'dev-sig-hash-444455556666',
        fully_signed_at: '2026-12-26T18:05:00.000Z',
      },
    },
    'developer',
  );
  assert.equal(fullySigned.status, 'fully_signed');
  assert.equal(fullySigned.canSignNow, false);
  assert.equal(fullySigned.canDownloadPdf, true);
  assert.equal(fullySigned.bothSigned, true);

  // PDF oficial é gerado com sucesso em fully_signed, multi-página com Certificado e Logo Oficial
  assert.doesNotThrow(() => assertContractReadyForPdf(fullySigned));
  const pdfDoc = buildCopyrightContractPdfDocument(fullySigned, null);
  assert.ok(
    pdfDoc.getNumberOfPages() >= 2,
    'PDF jurídico completo com 11 cláusulas + assinaturas + certificado deve ter >= 2 páginas',
  );
  const pdfBytes = pdfDoc.output('arraybuffer');
  assert.ok(pdfBytes.byteLength > 4000, 'PDF gerado deve conter conteúdo substancial');
  assert.equal(
    COPYRIGHT_CONTRACT_PDF_FILENAME,
    'Contrato_Direitos_Autorais_Mariane_Quintiliano_Assinado.pdf',
  );
});

test('Teste B.2: Gerador de PDF usa exclusivamente a Logo Oficial atual (pdfBrandLogo.ts) e formatação de data usa fuso America/Porto_Velho', () => {
  const pdfGenSrc = readProjectFile('src/utils/generateCopyrightContractPdf.ts');
  const brandLogoSrc = readProjectFile('src/utils/pdfBrandLogo.ts');

  assert.ok(pdfGenSrc.includes("from './pdfBrandLogo.js'"));
  assert.ok(pdfGenSrc.includes('loadOfficialPdfLogoDataUrl'));
  assert.ok(pdfGenSrc.includes('drawOfficialPdfBrandLogo'));
  assert.ok(
    brandLogoSrc.includes(
      '/assets/aistudio/WhatsApp_Image_2026-12-06_at_11.19.50_e4321b7e.jpeg',
    ),
  );

  // 2026-12-26T18:05:00.000Z em America/Porto_Velho (UTC-4) = 26/12/2026 às 14:05
  assert.equal(
    formatCopyrightSignatureDateTime('2026-12-26T18:05:00.000Z'),
    '26/12/2026 às 14:05',
  );
});

// ============================================================================
// TESTE C — Conferência Jurídica Exata (Dados, Cláusulas e Regras Contratuais)
// ============================================================================
test('Teste C.1: Todos os dados jurídicos oficiais e as 11 cláusulas conferem integralmente com o instrumento', () => {
  assert.equal(COPYRIGHT_CONTRACT_CLAUSES.length, 11);
  assert.equal(COPYRIGHT_CONTRACT_CODE, 'CRT-MQ-2026-0001');
  assert.equal(COPYRIGHT_CONTRACT_DEVELOPER_NAME, 'Weslei Alves Santos');
  assert.equal(COPYRIGHT_CONTRACT_DEVELOPER_CPF, '059.862.851-74');
  assert.equal(COPYRIGHT_CONTRACT_DEVELOPER_MARITAL_STATUS, 'Casado');
  assert.equal(
    COPYRIGHT_CONTRACT_DEVELOPER_ADDRESS,
    'Rua Cujubim, nº 2184, Bairro Apoio Social, Ariquemes/RO',
  );

  assert.equal(
    COPYRIGHT_CONTRACT_OWNER_NAME,
    'Mariane Quintiliano Malaquias da Silva',
  );
  assert.equal(COPYRIGHT_CONTRACT_OWNER_CPF, '052.084.822-58');
  assert.equal(
    COPYRIGHT_CONTRACT_OWNER_ADDRESS,
    'Rua Rio Grande do Norte, Setor 05, Bairro Setor 05, Ariquemes/RO',
  );
  assert.equal(
    COPYRIGHT_CONTRACT_OWNER_PROTECTED_EMAIL,
    'marianequintilianomqdesigner@gmail.com',
  );

  assert.equal(COPYRIGHT_CONTRACT_AMOUNT_BRL, 750);
  assert.equal(COPYRIGHT_CONTRACT_PAYMENT_TERMS, 'Pago à vista');
  assert.equal(COPYRIGHT_CONTRACT_DATE_LONG, '26 de dezembro de 2026');
  assert.equal(COPYRIGHT_CONTRACT_FORUM_CITY, 'Ariquemes/RO');
  assert.equal(COPYRIGHT_CONTRACT_SUPPORT_MONTHS, 24);
  assert.ok(COPYRIGHT_CONTRACT_TITLE.includes('CESSÃO DE DIREITOS PATRIMONIAIS'));

  const fullText = COPYRIGHT_CONTRACT_CLAUSES.map(
    (c) => `${c.title}\n${c.body}`,
  ).join('\n\n');

  // Dados das partes
  assert.ok(fullText.includes('Weslei Alves Santos'));
  assert.ok(fullText.includes('059.862.851-74'));
  assert.ok(fullText.includes('casado'));
  assert.ok(fullText.includes('Rua Cujubim, nº 2184, Bairro Apoio Social, Ariquemes/RO'));
  assert.ok(fullText.includes('Mariane Quintiliano Malaquias da Silva'));
  assert.ok(fullText.includes('052.084.822-58'));
  assert.ok(
    fullText.includes('Rua Rio Grande do Norte, Setor 05, Bairro Setor 05, Ariquemes/RO'),
  );

  // Valor, quitação e data
  assert.ok(fullText.includes('R$ 750,00'));
  assert.ok(fullText.includes('à vista'));

  // Proibição de uso de nome/logomarca/e-mail protegido (Cláusula Quarta)
  assert.ok(fullText.includes('marianequintilianomqdesigner@gmail.com'));
  assert.ok(fullText.includes('PROIBIDO'));
  assert.ok(fullText.includes('logomarca'));

  // Autorização de reaproveitamento da estrutura, paleta de cores e Figma (Cláusula Quinta)
  assert.ok(fullText.includes('estrutura técnica'));
  assert.ok(fullText.includes('paleta de cores'));
  assert.ok(fullText.includes('Figma'));

  // Suporte técnico de 24 meses (26/12/2026 a 26/12/2028) e critério de cobrança posterior (Cláusula Sexta)
  assert.ok(fullText.includes('24 (vinte e quatro) meses'));
  assert.ok(fullText.includes('26/12/2026 a 26/12/2028'));
  assert.ok(fullText.includes('critério do DESENVOLVEDOR'));

  // Validade jurídica MP 2.200-2/2001 e Lei 14.063/2020 + Foro Ariquemes/RO
  assert.ok(fullText.includes('2.200-2/2001'));
  assert.ok(fullText.includes('14.063/2020'));
  assert.ok(fullText.includes('Ariquemes/RO'));
});

test('Teste C.2: Modal de assinatura e painel executivo exibem textos jurídicos obrigatórios e aviso discreto ao desenvolvedor', () => {
  const modalSrc = readProjectFile('src/components/admin/SignaturePadModal.tsx');
  const tabSrc = readProjectFile('src/components/admin/CopyrightContractTab.tsx');

  // Textos exatos do Modal de Assinatura
  assert.ok(
    modalSrc.includes('Assinatura da Cliente Proprietária'),
  );
  assert.ok(modalSrc.includes('Assinatura do Desenvolvedor'));
  assert.ok(modalSrc.includes('Limpar assinatura'));
  assert.ok(
    modalSrc.includes(
      'Declaro que li integralmente todas as cláusulas deste contrato, concordo com seus termos nos moldes da Medida Provisória nº 2.200-2/2001 e da Lei nº 14.063/2020, e estou ciente de que esta assinatura é única, definitiva e irretratável.',
    ),
  );
  assert.ok(
    modalSrc.includes(
      'Atenção: a assinatura funciona apenas uma vez e não poderá ser refeita após confirmada.',
    ),
  );
  assert.ok(modalSrc.includes('Confirmar e Assinar Definitivamente'));

  // Textos exatos do Painel Executivo e Leitor
  assert.ok(tabSrc.includes('Direitos Autorais e Cessão do Sistema'));
  assert.ok(tabSrc.includes('Aguardando assinaturas (0 de 2)'));
  assert.ok(tabSrc.includes('Aguardando segunda assinatura (1 de 2)'));
  assert.ok(tabSrc.includes('Contrato Assinado e Selado (2 de 2)'));
  assert.ok(tabSrc.includes('Visualizar Contrato'));
  assert.ok(tabSrc.includes('Baixar Contrato Assinado (PDF)'));
  assert.ok(
    tabSrc.includes(
      'O download em PDF será liberado automaticamente após a assinatura das duas partes (Mariane e Weslei).',
    ),
  );
  assert.ok(
    tabSrc.includes(
      'Lembre-se de baixar sua cópia em PDF. Caso a proprietária desative seu acesso administrativo no futuro, sua conta não terá mais acesso ao portal.',
    ),
  );
  assert.ok(
    tabSrc.includes(
      'Contrato assinado por ambas as partes com sucesso. O download em PDF já está liberado.',
    ),
  );
  assert.ok(
    tabSrc.includes(
      'Sua assinatura foi registrada com sucesso. Aguardando a assinatura da outra parte para liberar o PDF.',
    ),
  );
});

// ============================================================================
// TESTE D — Vercel Hobby (<= 12 rotas), apiFetch, ZERO "&" e Regressão
// ============================================================================
test('Teste D.1: Limite Vercel Hobby (<= 12 rotas em /api/*.ts), uso de apiFetch e ZERO "&" em todos os arquivos do módulo', () => {
  const apiEntries = readdirSync(join(ROOT, 'api')).filter((name) =>
    name.endsWith('.ts'),
  );
  assert.ok(
    apiEntries.length <= 12,
    `Limite Vercel Hobby violado: ${apiEntries.length} rotas em /api/*.ts (${apiEntries.join(', ')})`,
  );

  const serviceSrc = readProjectFile('src/services/copyrightContractService.ts');
  assert.ok(serviceSrc.includes("import { apiFetch } from '../lib/apiFetch'"));
  assert.ok(serviceSrc.includes("apiFetch('/api/admin/copyright'"));
  assert.ok(serviceSrc.includes("'copyright_contract_get'"));
  assert.ok(serviceSrc.includes("'copyright_contract_sign'"));

  for (const relPath of [
    'src/utils/copyrightContract.ts',
    'src/utils/generateCopyrightContractPdf.ts',
    'src/components/admin/SignaturePadModal.tsx',
    'src/components/admin/CopyrightContractTab.tsx',
  ]) {
    const src = readProjectFile(relPath);
    assert.equal(
      src.includes(' & '),
      false,
      `${relPath} não pode conter " & " em textos visíveis`,
    );
  }
});
