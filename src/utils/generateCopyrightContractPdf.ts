import { jsPDF } from 'jspdf';
import {
  COPYRIGHT_CONTRACT_CLAUSES,
  COPYRIGHT_CONTRACT_CODE,
  COPYRIGHT_CONTRACT_DATE_LONG,
  COPYRIGHT_CONTRACT_SUPPORT_PERIOD_BR,
  COPYRIGHT_CONTRACT_TITLE,
  formatCopyrightSignatureDateTime,
  formatCurrencyBrl,
  formatShortSha256,
  type CopyrightContractData,
} from './copyrightContract.js';
import {
  drawOfficialPdfBrandLogo,
  loadOfficialPdfLogoDataUrl,
} from './pdfBrandLogo.js';
import {
  computeContainBox,
  normalizeSignatureImage,
  type NormalizedSignatureImage,
} from './signatureImageFit.js';

export const COPYRIGHT_CONTRACT_PDF_FILENAME =
  'Contrato_Direitos_Autorais_Mariane_Quintiliano_Assinado.pdf';

export interface PreparedPdfSignatureAssets {
  readonly owner?: NormalizedSignatureImage | null;
  readonly developer?: NormalizedSignatureImage | null;
}

/**
 * Trava obrigatória de segurança: impede a emissão do PDF oficial antes que
 * ambas as partes (Mariane e Weslei) tenham assinado e selado o instrumento.
 */
export function assertContractReadyForPdf(
  contract: CopyrightContractData | null | undefined,
): asserts contract is CopyrightContractData {
  if (!contract) {
    throw new Error(
      'Dados do contrato indisponíveis para geração do documento oficial.',
    );
  }
  if (
    contract.status !== 'fully_signed' ||
    !contract.ownerSignedAt ||
    !contract.developerSignedAt
  ) {
    throw new Error(
      'O download em PDF só é liberado após a assinatura eletrônica definitiva das duas partes (Mariane e Weslei).',
    );
  }
}

function sanitizePdfText(value: string | null | undefined): string {
  return String(value ?? '')
    .replace(/\s*&\s*/g, ' e ')
    .replace(/\u2014/g, '-')
    .replace(/\u2013/g, '-')
    .trim();
}

function tryAddContainedSignatureImage(
  doc: jsPDF,
  dataUrl: string | null,
  imgW: number,
  imgH: number,
  boxX: number,
  boxY: number,
  boxW: number,
  boxH: number,
  padX: number,
  padY: number,
  alias: string,
): boolean {
  if (!dataUrl || !dataUrl.startsWith('data:image/png;base64,')) {
    return false;
  }
  try {
    const fit = computeContainBox(
      imgW,
      imgH,
      boxX,
      boxY,
      boxW,
      boxH,
      padX,
      padY,
    );
    doc.addImage(
      dataUrl,
      'PNG',
      fit.x,
      fit.y,
      fit.width,
      fit.height,
      alias,
      'FAST',
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Constrói o documento PDF A4 oficial completo do Contrato de Direitos Autorais
 * já assinado e selado por ambas as partes, usando a Logo Oficial atual (`pdfBrandLogo.ts`),
 * quebra inteligente de página, assinaturas simétricas perfeitamente centralizadas
 * via `computeContainBox` e Certificado de Autenticidade com tipografia limpa.
 */
export function buildCopyrightContractPdfDocument(
  contract: CopyrightContractData,
  logoDataUrl?: string | null,
  preparedSignatures?: PreparedPdfSignatureAssets | null,
): jsPDF {
  assertContractReadyForPdf(contract);

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 16;
  const contentWidth = pageWidth - marginX * 2;
  const footerReservedHeight = 16;
  const maxCursorY = pageHeight - footerReservedHeight;

  const contractCode = sanitizePdfText(
    contract.contractCode || COPYRIGHT_CONTRACT_CODE,
  );
  const contractTitle = sanitizePdfText(
    contract.contractTitle || COPYRIGHT_CONTRACT_TITLE,
  );
  const clauses =
    contract.clauses && contract.clauses.length > 0
      ? contract.clauses
      : COPYRIGHT_CONTRACT_CLAUSES;

  // Cabeçalho institucional premium com a Logo Oficial atual do estúdio
  doc.setFillColor(18, 18, 18);
  doc.rect(0, 0, pageWidth, 40, 'F');
  doc.setDrawColor(201, 162, 75);
  doc.setLineWidth(0.7);
  doc.line(0, 40, pageWidth, 40);

  drawOfficialPdfBrandLogo(doc, {
    cx: marginX + 11,
    cy: 20,
    radius: 11,
    logoDataUrl: logoDataUrl ?? null,
  });

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(212, 175, 85);
  doc.text('Mariane Quintiliano - Nail Designer', marginX + 26, 12);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.4);
  doc.setTextColor(247, 241, 227);
  const titleLines = doc.splitTextToSize(contractTitle, contentWidth - 28);
  doc.text(titleLines.slice(0, 3), marginX + 26, 17.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.8);
  doc.setTextColor(196, 184, 158);
  doc.text(
    `Código de Verificação: ${contractCode}   |   Status: Assinado e Selado (2 de 2)   |   Foro: ${sanitizePdfText(contract.forumCity)}`,
    marginX + 26,
    35.5,
  );

  let cursorY = 47;

  const addContinuationPage = () => {
    doc.addPage();
    doc.setFillColor(248, 244, 234);
    doc.rect(0, 0, pageWidth, 12, 'F');
    doc.setDrawColor(201, 162, 75);
    doc.setLineWidth(0.35);
    doc.line(0, 12, pageWidth, 12);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(122, 93, 28);
    doc.text(
      `Mariane Quintiliano - Nail Designer  |  Contrato de Direitos Autorais (${contractCode})`,
      marginX,
      7.8,
    );
    cursorY = 19;
  };

  const ensureSpace = (neededMm: number) => {
    if (cursorY + neededMm > maxCursorY) {
      addContinuationPage();
    }
  };

  // Quadro resumo de qualificação e condições comerciais
  const summaryLines = [
    `CLIENTE PROPRIETÁRIA (CESSIONÁRIA): ${sanitizePdfText(contract.ownerFullName)}, CPF ${sanitizePdfText(contract.ownerCpf)}, residente em ${sanitizePdfText(contract.ownerAddress)}, e-mail oficial ${sanitizePdfText(contract.ownerProtectedEmail)}.`,
    `DESENVOLVEDOR (CEDENTE): ${sanitizePdfText(contract.developerFullName)}, ${sanitizePdfText(contract.developerMaritalStatus).toLowerCase()}, CPF ${sanitizePdfText(contract.developerCpf)}, residente em ${sanitizePdfText(contract.developerAddress)}.`,
    `CONDIÇÕES COMERCIAIS: Valor ${formatCurrencyBrl(contract.amountBrl)} (${sanitizePdfText(contract.paymentTerms)}) | Data do Instrumento: ${COPYRIGHT_CONTRACT_DATE_LONG} | Suporte Técnico: ${contract.supportMonths} meses (${COPYRIGHT_CONTRACT_SUPPORT_PERIOD_BR}) | Foro: ${sanitizePdfText(contract.forumCity)}.`,
  ];

  const wrappedSummaryBlocks = summaryLines.map((line) =>
    doc.splitTextToSize(line, contentWidth - 8),
  );
  const summaryBoxHeight =
    8 +
    wrappedSummaryBlocks.reduce((acc, lines) => acc + lines.length * 3.8 + 2, 0);

  ensureSpace(summaryBoxHeight + 4);
  doc.setFillColor(250, 247, 238);
  doc.setDrawColor(201, 162, 75);
  doc.setLineWidth(0.35);
  doc.roundedRect(marginX, cursorY, contentWidth, summaryBoxHeight, 2, 2, 'FD');

  let innerY = cursorY + 5.5;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.2);
  doc.setTextColor(135, 100, 28);
  doc.text('RESUMO DE QUALIFICAÇÃO E CONDIÇÕES DO CONTRATO', marginX + 4, innerY);
  innerY += 4.5;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.9);
  doc.setTextColor(42, 42, 42);
  for (const lines of wrappedSummaryBlocks) {
    doc.text(lines, marginX + 4, innerY);
    innerY += lines.length * 3.8 + 2;
  }

  cursorY += summaryBoxHeight + 6;

  // Renderização das 11 cláusulas oficiais sem corte de linhas ou títulos órfãos
  for (const clause of clauses) {
    const cleanTitle = sanitizePdfText(clause.title);
    const cleanBody = sanitizePdfText(clause.body);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.1);
    const titleWrapped = doc.splitTextToSize(cleanTitle, contentWidth);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.8);
    const bodyWrapped = doc.splitTextToSize(cleanBody, contentWidth);

    const clauseHeight =
      titleWrapped.length * 4.3 + bodyWrapped.length * 4.1 + 5.5;
    ensureSpace(clauseHeight);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.1);
    doc.setTextColor(26, 26, 26);
    doc.text(titleWrapped, marginX, cursorY);
    cursorY += titleWrapped.length * 4.3 + 1.2;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.8);
    doc.setTextColor(52, 52, 52);
    doc.text(bodyWrapped, marginX, cursorY);
    cursorY += bodyWrapped.length * 4.1 + 4.3;
  }

  // Local, data e bloco indivisível de assinaturas lado a lado
  const gap = 8;
  const colWidth = (contentWidth - gap) / 2;
  const sigBoxHeight = 64;

  ensureSpace(sigBoxHeight + 18);
  cursorY += 3;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(28, 28, 28);
  doc.text(
    `${sanitizePdfText(contract.forumCity)}, ${COPYRIGHT_CONTRACT_DATE_LONG}.`,
    pageWidth / 2,
    cursorY,
    { align: 'center' },
  );
  cursorY += 8;

  const drawPartySignatureBox = (options: {
    readonly x: number;
    readonly y: number;
    readonly roleHeading: string;
    readonly fullName: string;
    readonly cpf: string;
    readonly signedAt: string | null;
    readonly signatureDataUrl: string | null;
    readonly normalizedImage: NormalizedSignatureImage | null | undefined;
    readonly signatureHash: string | null;
    readonly alias: string;
  }) => {
    const { x, y } = options;

    // Moldura externa dourada elegante (idêntica para Mariane e Weslei)
    doc.setFillColor(252, 249, 241);
    doc.setDrawColor(201, 162, 75);
    doc.setLineWidth(0.45);
    doc.roundedRect(x, y, colWidth, sigBoxHeight, 2.2, 2.2, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.6);
    doc.setTextColor(145, 108, 32);
    doc.text(sanitizePdfText(options.roleHeading), x + colWidth / 2, y + 5.8, {
      align: 'center',
    });

    // Caixa interna branca padronizada de assinatura gráfica
    const signatureBoxX = x + 6;
    const signatureBoxY = y + 8.5;
    const signatureBoxW = colWidth - 12;
    const signatureBoxH = 23;
    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(225, 214, 185);
    doc.setLineWidth(0.28);
    doc.roundedRect(
      signatureBoxX,
      signatureBoxY,
      signatureBoxW,
      signatureBoxH,
      1.6,
      1.6,
      'FD',
    );

    const effectiveSrc =
      options.normalizedImage?.dataUrl || options.signatureDataUrl;
    const effectiveW = options.normalizedImage?.width ?? 420;
    const effectiveH = options.normalizedImage?.height ?? 140;

    // Centralização exata com respiro confortável (padX = 8mm, padY = 4mm)
    const addedImage = tryAddContainedSignatureImage(
      doc,
      effectiveSrc,
      effectiveW,
      effectiveH,
      signatureBoxX,
      signatureBoxY,
      signatureBoxW,
      signatureBoxH,
      8,
      4,
      options.alias,
    );

    if (!addedImage) {
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(7.6);
      doc.setTextColor(115, 105, 84);
      doc.text(
        'Assinatura gráfica pendente de selo definitivo',
        x + colWidth / 2,
        signatureBoxY + signatureBoxH / 2 + 1,
        { align: 'center' },
      );
    }

    // Linha dourada abaixo do quadro da assinatura
    const goldLineY = signatureBoxY + signatureBoxH + 3.2;
    doc.setDrawColor(180, 146, 72);
    doc.setLineWidth(0.35);
    doc.line(x + 7, goldLineY, x + colWidth - 7, goldLineY);

    // Nome completo centralizado
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.4);
    doc.setTextColor(22, 22, 22);
    const nameLines = doc.splitTextToSize(
      sanitizePdfText(options.fullName),
      colWidth - 8,
    );
    const visibleNameLines = nameLines.slice(0, 2);
    const nameStartY = goldLineY + 4.5;
    doc.text(visibleNameLines, x + colWidth / 2, nameStartY, {
      align: 'center',
    });

    // CPF, Data/Hora (RO) e Selo SHA-256 real
    const metaStartY = nameStartY + visibleNameLines.length * 3.6 + 1;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(62, 62, 62);
    doc.text(
      `CPF: ${sanitizePdfText(options.cpf)}`,
      x + colWidth / 2,
      metaStartY,
      { align: 'center' },
    );
    doc.text(
      `Assinado em: ${formatCopyrightSignatureDateTime(options.signedAt)} (RO)`,
      x + colWidth / 2,
      metaStartY + 3.9,
      { align: 'center' },
    );

    const shaLabel = options.signatureHash
      ? `SHA-256: ${formatShortSha256(options.signatureHash, 26)}`
      : 'SHA-256: Pendente de selo criptográfico';
    doc.setFont('courier', 'normal');
    doc.setFontSize(6.6);
    doc.setTextColor(100, 82, 42);
    doc.text(shaLabel, x + colWidth / 2, metaStartY + 7.9, {
      align: 'center',
    });
  };

  drawPartySignatureBox({
    x: marginX,
    y: cursorY,
    roleHeading: 'CLIENTE PROPRIETÁRIA (CESSIONÁRIA)',
    fullName: contract.ownerFullName,
    cpf: contract.ownerCpf,
    signedAt: contract.ownerSignedAt,
    signatureDataUrl: contract.ownerSignatureDataUrl,
    normalizedImage: preparedSignatures?.owner,
    signatureHash: contract.ownerSignatureHashSha256,
    alias: 'owner-signature-png',
  });

  drawPartySignatureBox({
    x: marginX + colWidth + gap,
    y: cursorY,
    roleHeading: 'DESENVOLVEDOR (CEDENTE)',
    fullName: contract.developerFullName,
    cpf: contract.developerCpf,
    signedAt: contract.developerSignedAt,
    signatureDataUrl: contract.developerSignatureDataUrl,
    normalizedImage: preparedSignatures?.developer,
    signatureHash: contract.developerSignatureHashSha256,
    alias: 'developer-signature-png',
  });

  cursorY += sigBoxHeight + 8;

  // Bloco final: Certificado de Autenticidade e Integridade Eletrônica
  const certEntries = [
    `Código de Verificação: ${contractCode}  |  Selado definitivamente em: ${formatCopyrightSignatureDateTime(contract.fullySignedAt)} (America/Porto_Velho)`,
    `Hash SHA-256 do Texto Canônico: ${contract.canonicalTextHashSha256 ?? 'Registrado no banco de dados oficial'}`,
    `Hash SHA-256 do Documento Selado: ${contract.finalDocumentHashSha256 ?? 'Registrado no banco de dados oficial'}`,
    `IP Cliente Proprietária: ${contract.ownerSignatureIp ?? 'Pendente de registro'}  |  IP Desenvolvedor: ${contract.developerSignatureIp ?? 'Pendente de registro'}`,
    `SHA-256 Assinatura Mariane: ${contract.ownerSignatureHashSha256 ?? 'Pendente de selo criptográfico'}`,
    `SHA-256 Assinatura Weslei: ${contract.developerSignatureHashSha256 ?? 'Pendente de selo criptográfico'}`,
  ];

  doc.setFont('courier', 'normal');
  doc.setFontSize(6.6);
  const certInnerWidth = contentWidth - 10;
  const wrappedCertEntries = certEntries.map((entry) =>
    doc.splitTextToSize(sanitizePdfText(entry), certInnerWidth),
  );
  const certLinesHeight = wrappedCertEntries.reduce(
    (acc, lines) => acc + lines.length * 3.6 + 1.5,
    0,
  );
  const certHeight = Math.max(54, 18.5 + certLinesHeight + 3);

  ensureSpace(certHeight + 2);

  doc.setFillColor(20, 20, 20);
  doc.setDrawColor(201, 162, 75);
  doc.setLineWidth(0.5);
  doc.roundedRect(marginX, cursorY, contentWidth, certHeight, 2.5, 2.5, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.8);
  doc.setTextColor(212, 175, 85);
  doc.text(
    'CERTIFICADO DE AUTENTICIDADE E INTEGRIDADE ELETRÔNICA',
    marginX + 5,
    cursorY + 6.5,
  );

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.4);
  doc.setTextColor(235, 228, 212);
  doc.text(
    'Validade jurídica nos termos do art. 10, § 2º, da Medida Provisória nº 2.200-2/2001 e da Lei nº 14.063/2020.',
    marginX + 5,
    cursorY + 11.5,
  );

  doc.setFont('courier', 'normal');
  doc.setFontSize(6.6);
  doc.setTextColor(216, 205, 180);
  let certY = cursorY + 17.5;
  for (const wrapped of wrappedCertEntries) {
    doc.text(wrapped, marginX + 5, certY);
    certY += wrapped.length * 3.6 + 1.5;
  }

  // Rodapé institucional com paginação "Página X de Y" em todas as páginas
  const totalPages = doc.getNumberOfPages();
  for (let pageNumber = 1; pageNumber <= totalPages; pageNumber += 1) {
    doc.setPage(pageNumber);
    doc.setDrawColor(218, 204, 170);
    doc.setLineWidth(0.25);
    doc.line(marginX, pageHeight - 12, pageWidth - marginX, pageHeight - 12);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.4);
    doc.setTextColor(110, 102, 84);
    doc.text(
      `Mariane Quintiliano - Nail Designer  |  Documento Oficial ${contractCode}`,
      marginX,
      pageHeight - 7.5,
    );
    doc.text(
      `Página ${pageNumber} de ${totalPages}`,
      pageWidth - marginX,
      pageHeight - 7.5,
      { align: 'right' },
    );
  }

  return doc;
}

/**
 * Carrega a Logo Oficial atual (`pdfBrandLogo.ts`), normaliza e centraliza
 * ambas as assinaturas via `normalizeSignatureImage(...)`, gera o PDF jurídico oficial
 * e inicia o download com nome padronizado.
 * Recusa gerar o arquivo caso o contrato não esteja em `fully_signed`.
 */
export async function generateCopyrightContractPdf(
  contract: CopyrightContractData,
): Promise<string> {
  assertContractReadyForPdf(contract);

  const [logoDataUrl, ownerSignature, developerSignature] = await Promise.all([
    loadOfficialPdfLogoDataUrl(),
    contract.ownerSignatureDataUrl
      ? normalizeSignatureImage(contract.ownerSignatureDataUrl)
      : Promise.resolve(null),
    contract.developerSignatureDataUrl
      ? normalizeSignatureImage(contract.developerSignatureDataUrl)
      : Promise.resolve(null),
  ]);

  const doc = buildCopyrightContractPdfDocument(contract, logoDataUrl, {
    owner: ownerSignature,
    developer: developerSignature,
  });
  doc.save(COPYRIGHT_CONTRACT_PDF_FILENAME);
  return COPYRIGHT_CONTRACT_PDF_FILENAME;
}
