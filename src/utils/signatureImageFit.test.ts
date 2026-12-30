import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  COPYRIGHT_CONTRACT_CODE,
  normalizeCopyrightContractPayload,
} from './copyrightContract.js';
import { buildCopyrightContractPdfDocument } from './generateCopyrightContractPdf.js';
import {
  clearNormalizedSignatureCache,
  computeContainBox,
  findInkBoundingBox,
  hasOpaqueLightBackground,
  normalizeSignatureImage,
} from './signatureImageFit.js';

const ROOT = process.cwd();

function readProjectFile(relativePath: string): string {
  return readFileSync(join(ROOT, relativePath), 'utf8');
}

const VALID_SAMPLE_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

// ============================================================================
// 1. TESTES DE computeContainBox — Largas, Altas e Quadradas
// ============================================================================
test('computeContainBox centraliza com precisão assinaturas largas, altas e quadradas sem corte ou distorção', () => {
  const boxX = 22;
  const boxY = 100;
  const boxW = 73;
  const boxH = 23;
  const padX = 8;
  const padY = 4;

  const cases = [
    { label: 'larga (600x120)', imgW: 600, imgH: 120 },
    { label: 'alta (120x360)', imgW: 120, imgH: 360 },
    { label: 'quadrada (200x200)', imgW: 200, imgH: 200 },
    { label: 'muito larga (900x90)', imgW: 900, imgH: 90 },
  ];

  for (const item of cases) {
    const fit = computeContainBox(
      item.imgW,
      item.imgH,
      boxX,
      boxY,
      boxW,
      boxH,
      padX,
      padY,
    );

    const innerLeft = boxX + padX;
    const innerRight = boxX + boxW - padX;
    const innerTop = boxY + padY;
    const innerBottom = boxY + boxH - padY;

    // 100% dentro da área interna útil com respiro
    assert.ok(
      fit.x >= innerLeft - 1e-9,
      `${item.label}: x (${fit.x}) invadiu margem esquerda (${innerLeft})`,
    );
    assert.ok(
      fit.x + fit.width <= innerRight + 1e-9,
      `${item.label}: direita (${fit.x + fit.width}) ultrapassou limite (${innerRight})`,
    );
    assert.ok(
      fit.y >= innerTop - 1e-9,
      `${item.label}: y (${fit.y}) invadiu margem superior (${innerTop})`,
    );
    assert.ok(
      fit.y + fit.height <= innerBottom + 1e-9,
      `${item.label}: base (${fit.y + fit.height}) ultrapassou limite (${innerBottom})`,
    );

    // Centralização horizontal e vertical exata (margens simétricas)
    const leftGap = fit.x - boxX;
    const rightGap = boxX + boxW - (fit.x + fit.width);
    const topGap = fit.y - boxY;
    const bottomGap = boxY + boxH - (fit.y + fit.height);

    assert.ok(
      Math.abs(leftGap - rightGap) < 1e-9,
      `${item.label}: centralização horizontal assimétrica (${leftGap} vs ${rightGap})`,
    );
    assert.ok(
      Math.abs(topGap - bottomGap) < 1e-9,
      `${item.label}: centralização vertical assimétrica (${topGap} vs ${bottomGap})`,
    );

    // Preservação exata de proporção (zero distorção)
    const originalRatio = item.imgW / item.imgH;
    const fittedRatio = fit.width / fit.height;
    assert.ok(
      Math.abs(originalRatio - fittedRatio) < 1e-9,
      `${item.label}: proporção alterada (${originalRatio} vs ${fittedRatio})`,
    );
  }
});

// ============================================================================
// 2. TESTES DE AUTO-TRIM (findInkBoundingBox) — Fundo Creme + Linha Guia Antiga
// ============================================================================
test('findInkBoundingBox recorta grande espaço vazio superior e linha-guia antiga em assinaturas salvas na borda inferior (como a da Mariane)', () => {
  const width = 240;
  const height = 120;
  const rgba = new Uint8ClampedArray(width * height * 4);

  // Preenche com fundo creme opaco #FCF9F1 (252, 249, 241, 255)
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = 252;
    rgba[i + 1] = 249;
    rgba[i + 2] = 241;
    rgba[i + 3] = 255;
  }

  // Simula a linha-guia dourada clara gravada na versão antiga em y = 100
  for (let x = 20; x < 220; x += 1) {
    const idx = (100 * width + x) * 4;
    rgba[idx] = 227;
    rgba[idx + 1] = 213;
    rgba[idx + 2] = 182;
    rgba[idx + 3] = 255;
  }

  // Simula assinatura escura (#141414) desenhada perto da borda inferior (x=54..176, y=86..113)
  for (let y = 86; y <= 113; y += 1) {
    for (let x = 54; x <= 176; x += 4) {
      const idx = (y * width + x) * 4;
      rgba[idx] = 20;
      rgba[idx + 1] = 20;
      rgba[idx + 2] = 20;
      rgba[idx + 3] = 255;
    }
  }

  assert.equal(hasOpaqueLightBackground(rgba, width, height), true);

  const bbox = findInkBoundingBox(rgba, width, height);
  assert.ok(bbox, 'Bounding box da tinta deve ser detectado');
  assert.equal(bbox.minX, 54);
  assert.equal(bbox.maxX, 174); // 54 + 30*4 = 174
  assert.equal(bbox.minY, 86, 'Todo o espaço vazio superior (0..85) deve ser removido');
  assert.equal(bbox.maxY, 113);
  assert.equal(bbox.width, 121);
  assert.equal(bbox.height, 28);
});

test('findInkBoundingBox recorta perfeitamente assinaturas PNG com fundo transparente', () => {
  const width = 200;
  const height = 100;
  const rgba = new Uint8ClampedArray(width * height * 4); // tudo transparente (alpha = 0)

  for (let y = 30; y <= 65; y += 1) {
    for (let x = 40; x <= 150; x += 5) {
      const idx = (y * width + x) * 4;
      rgba[idx] = 18;
      rgba[idx + 1] = 18;
      rgba[idx + 2] = 18;
      rgba[idx + 3] = 255;
    }
  }

  assert.equal(hasOpaqueLightBackground(rgba, width, height), false);
  const bbox = findInkBoundingBox(rgba, width, height);
  assert.ok(bbox);
  assert.equal(bbox.minX, 40);
  assert.equal(bbox.maxX, 150);
  assert.equal(bbox.minY, 30);
  assert.equal(bbox.maxY, 65);
});

test('normalizeSignatureImage faz fallback seguro em ambiente Node sem quebrar', async () => {
  clearNormalizedSignatureCache();
  const result = await normalizeSignatureImage(VALID_SAMPLE_PNG);
  assert.equal(result.dataUrl, VALID_SAMPLE_PNG);
  assert.ok(result.width > 0);
  assert.ok(result.height > 0);
});

// ============================================================================
// 3. SINCRONIZAÇÃO ARENA AI (TOP-LEVEL ALIASES) + CENÁRIO B EXCLUSIVO WESLEI
// ============================================================================
test('normalizeCopyrightContractPayload lê todos os aliases da Arena AI e habilita regularização única exclusivamente para Weslei sem afetar Mariane', () => {
  const ownerHash =
    '70f10c87451b2c9a8d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c';
  const devHash =
    '99a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c2d1e0f9a8';

  // Cenário B (Produção antes da regularização do Weslei)
  const scenarioBDeveloperView = normalizeCopyrightContractPayload(
    {
      ok: true,
      authorized: true,
      viewer_party: 'developer',
      status: 'fully_signed',
      contract_code: COPYRIGHT_CONTRACT_CODE,
      owner_signed_at: '2026-12-28T15:30:00.000Z',
      owner_signature_data_url: VALID_SAMPLE_PNG,
      owner_signature_sha256: ownerHash,
      owner_signed_ip: '177.200.14.82',
      owner_needs_signature_completion: false,
      developer_signed_at: '2026-12-27T18:10:00.000Z',
      developer_signature_data_url: null,
      developer_signature_sha256: null,
      developer_signed_ip: null,
      developer_needs_signature_completion: true,
      canonical_text_sha256: 'canonical-top-level-hash',
      sealed_document_sha256: 'sealed-top-level-hash',
      sealed_at: '2026-12-28T15:30:00.000Z',
    },
    'developer',
  );

  assert.equal(scenarioBDeveloperView.ownerSignatureHashSha256, ownerHash);
  assert.equal(scenarioBDeveloperView.ownerSignatureIp, '177.200.14.82');
  assert.equal(scenarioBDeveloperView.canonicalTextHashSha256, 'canonical-top-level-hash');
  assert.equal(scenarioBDeveloperView.finalDocumentHashSha256, 'sealed-top-level-hash');
  assert.equal(scenarioBDeveloperView.ownerNeedsSignatureCompletion, false);
  assert.equal(scenarioBDeveloperView.developerNeedsSignatureCompletion, true);
  assert.equal(scenarioBDeveloperView.canSignNow, true);

  // Mesmos dados vistos pela Mariane: Mariane NUNCA é solicitada a assinar novamente
  const scenarioBOwnerView = normalizeCopyrightContractPayload(
    {
      ok: true,
      authorized: true,
      viewer_party: 'owner',
      status: 'fully_signed',
      contract_code: COPYRIGHT_CONTRACT_CODE,
      owner_signed_at: '2026-12-28T15:30:00.000Z',
      owner_signature_data_url: VALID_SAMPLE_PNG,
      owner_signature_sha256: ownerHash,
      owner_signed_ip: '177.200.14.82',
      owner_needs_signature_completion: false,
      developer_signed_at: '2026-12-27T18:10:00.000Z',
      developer_signature_data_url: null,
      developer_signature_sha256: null,
      developer_needs_signature_completion: true,
    },
    'owner',
  );
  assert.equal(scenarioBOwnerView.ownerNeedsSignatureCompletion, false);
  assert.equal(scenarioBOwnerView.canSignNow, false);
  assert.equal(scenarioBOwnerView.viewerPending, false);

  // Pós-regularização: ambos selados com imagem + SHA-256 + IP real
  const bothSealed = normalizeCopyrightContractPayload(
    {
      ok: true,
      authorized: true,
      viewer_party: 'developer',
      status: 'fully_signed',
      contract_code: COPYRIGHT_CONTRACT_CODE,
      owner_signed_at: '2026-12-28T15:30:00.000Z',
      owner_signature_data_url: VALID_SAMPLE_PNG,
      owner_signature_sha256: ownerHash,
      owner_signed_ip: '177.200.14.82',
      owner_needs_signature_completion: false,
      developer_signed_at: '2026-12-27T18:10:00.000Z',
      developer_signature_data_url: VALID_SAMPLE_PNG,
      developer_signature_sha256: devHash,
      developer_signed_ip: '189.45.22.10',
      developer_needs_signature_completion: false,
      canonical_text_sha256: 'canonical-top-level-hash',
      sealed_document_sha256: 'final-recalculated-sealed-hash',
      sealed_at: '2026-12-28T15:30:00.000Z',
    },
    'developer',
  );

  assert.equal(bothSealed.developerSignatureHashSha256, devHash);
  assert.equal(bothSealed.developerSignatureIp, '189.45.22.10');
  assert.equal(bothSealed.developerNeedsSignatureCompletion, false);
  assert.equal(bothSealed.canSignNow, false);

  // Gera PDF com ambas as assinaturas e selos reais sem erros
  const pdfDoc = buildCopyrightContractPdfDocument(bothSealed, null, {
    owner: { dataUrl: VALID_SAMPLE_PNG, width: 420, height: 140, trimmed: true },
    developer: { dataUrl: VALID_SAMPLE_PNG, width: 420, height: 140, trimmed: true },
  });
  assert.ok(pdfDoc.getNumberOfPages() >= 2);
  const rawPdfString = pdfDoc.output('datauristring');
  assert.ok(rawPdfString.length > 5000);
});

// ============================================================================
// 4. VERIFICAÇÃO ESTRUTURAL DA PÁGINA, PDF, MODAL, VERCEL HOBBY E ZERO "&"
// ============================================================================
test('Página, PDF e Modal atendem às 4 frentes: simetria, SHA-256 fora da assinatura, regularização Weslei, <= 12 rotas e ZERO "&"', () => {
  const tabSrc = readProjectFile('src/components/admin/CopyrightContractTab.tsx');
  const pdfSrc = readProjectFile('src/utils/generateCopyrightContractPdf.ts');
  const modalSrc = readProjectFile('src/components/admin/SignaturePadModal.tsx');
  const fitSrc = readProjectFile('src/utils/signatureImageFit.ts');

  // Frente 2 — Página simétrica, centralizada, SHA-256/IP fora do quadro branco e regularização exclusiva
  assert.ok(tabSrc.includes('grid-cols-1 lg:grid-cols-2 gap-4 items-stretch'));
  assert.ok(tabSrc.includes('h-32 sm:h-36 w-full rounded-xl bg-[#FAF8F3]'));
  assert.ok(tabSrc.includes('normalizeSignatureImage'));
  assert.ok(tabSrc.includes('crypto-footer'));
  assert.ok(tabSrc.includes('Registrar Assinatura Gráfica e Selar'));
  assert.ok(tabSrc.includes('contract.developerNeedsSignatureCompletion'));
  assert.ok(tabSrc.includes('copyright-pdf-incomplete-seal-notice'));

  // Frente 3 — PDF simétrico com computeContainBox + normalizeSignatureImage + linhas próprias no Certificado
  assert.ok(pdfSrc.includes('normalizeSignatureImage'));
  assert.ok(pdfSrc.includes('computeContainBox'));
  assert.ok(pdfSrc.includes('SHA-256 Assinatura Mariane:'));
  assert.ok(pdfSrc.includes('SHA-256 Assinatura Weslei:'));
  assert.equal(
    pdfSrc.includes('Assinatura eletrônica autenticada'),
    false,
    'PDF não deve usar fallback genérico antigo no quadro do Desenvolvedor',
  );
  assert.equal(
    pdfSrc.includes('Aguardando selo criptográfico'),
    false,
    'PDF não deve exibir "Aguardando selo criptográfico"',
  );

  // Frente 4 — SignaturePadModal com DPR, linha-guia CSS separada e normalizeSignatureImage
  assert.ok(modalSrc.includes('normalizeSignatureImage'));
  assert.ok(modalSrc.includes('signature-pad-center-guide'));
  assert.ok(modalSrc.includes('window.devicePixelRatio'));

  // Limite Vercel Hobby (<= 12 rotas diretas em /api/*.ts)
  const apiRoutes = readdirSync(join(ROOT, 'api')).filter((f) =>
    f.endsWith('.ts'),
  );
  assert.ok(
    apiRoutes.length <= 12,
    `Limite Vercel Hobby violado: ${apiRoutes.length} rotas (${apiRoutes.join(', ')})`,
  );

  // ZERO símbolo " & " nos arquivos criados/modificados
  for (const [label, src] of [
    ['signatureImageFit.ts', fitSrc],
    ['CopyrightContractTab.tsx', tabSrc],
    ['generateCopyrightContractPdf.ts', pdfSrc],
    ['SignaturePadModal.tsx', modalSrc],
  ] as const) {
    assert.equal(
      src.includes(' & '),
      false,
      `${label} não pode conter " & " em textos visíveis`,
    );
  }
});
