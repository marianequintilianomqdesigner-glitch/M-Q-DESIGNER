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

export const COPYRIGHT_CONTRACT_PDF_FILENAME =
  'Contrato_Direitos_Autorais_Mariane_Quintiliano_Assinado.pdf';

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

function tryAddSignatureImage(
  doc: jsPDF,
  dataUrl: string | null,
  x: number,
  y: number,
  width: number,
  height: number,
  alias: string,
): boolean {
  if (!dataUrl || !dataUrl.startsWith('data:image/png;base64,')) {
    return false;
  }
  try {
    doc.addImage(dataUrl, 'PNG', x, y, width, height, alias, 'FAST');
    return true;
  } catch {
    return false;
  }
}

/**
 * Constrói o documento PDF A4 oficial completo do Contrato de Direitos Autorais
 * já assinado e selado por ambas as partes, usando a Logo Oficial atual (`pdfBrandLogo.ts`),
 * quebra inteligente de página, assinaturas lado a lado e Certificado de Autenticidade.
 */
export function buildCopyrightContractPdfDocument(
  contract: CopyrightContractData,
  logoDataUrl?: string | null,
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
  ensureSpace(72);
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

  const gap = 8;
  const colWidth = (contentWidth - gap) / 2;
  const sigBoxHeight = 56;

  const drawPartySignatureBox = (options: {
    readonly x: number;
    readonly y: number;
    readonly roleHeading: string;
    readonly fullName: string;
    readonly cpf: string;
    readonly signedAt: string | null;
    readonly signatureDataUrl: string | null;
    readonly signatureHash: string | null;
    readonly alias: string;
  }) => {
    const { x, y } = options;
    doc.setFillColor(252, 249, 241);
    doc.setDrawColor(201, 162, 75);
    doc.setLineWidth(0.4);
    doc.roundedRect(x, y, colWidth, sigBoxHeight, 2, 2, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.6);
    doc.setTextColor(145, 108, 32);
    doc.text(sanitizePdfText(options.roleHeading), x + colWidth / 2, y + 5.5, {
      align: 'center',
    });

    // Área da assinatura manuscrita PNG
    const sigImgY = y + 8;
    const sigImgW = colWidth - 14;
    const sigImgH = 19;
    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(225, 214, 185);
    doc.setLineWidth(0.25);
    doc.roundedRect(x + 7, sigImgY, sigImgW, sigImgH, 1.5, 1.5, 'FD');

    const addedImage = tryAddSignatureImage(
      doc,
      options.signatureDataUrl,
      x + 9,
      sigImgY + 1.5,
      sigImgW - 4,
      sigImgH - 3,
      options.alias,
    );
    if (!addedImage) {
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(8);
      doc.setTextColor(95, 95, 95);
      doc.text(
        'Assinatura eletrônica autenticada',
        x + colWidth / 2,
        sigImgY + sigImgH / 2 + 1,
        { align: 'center' },
      );
    }

    // Linha de assinatura
    doc.setDrawColor(180, 146, 72);
    doc.setLineWidth(0.35);
    doc.line(x + 7, y + 30.5, x + colWidth - 7, y + 30.5);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.4);
    doc.setTextColor(22, 22, 22);
    const nameLines = doc.splitTextToSize(
      sanitizePdfText(options.fullName),
      colWidth - 8,
    );
    doc.text(nameLines.slice(0, 2), x + colWidth / 2, y + 35, {
      align: 'center',
    });

    const metaStartY = y + 35 + nameLines.slice(0, 2).length * 3.6 + 0.5;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(65, 65, 65);
    doc.text(
      `CPF: ${sanitizePdfText(options.cpf)}`,
      x + colWidth / 2,
      metaStartY,
      { align: 'center' },
    );
    doc.text(
      `Assinado em: ${formatCopyrightSignatureDateTime(options.signedAt)} (RO)`,
      x + colWidth / 2,
      metaStartY + 3.8,
      { align: 'center' },
    );
    doc.setFont('courier', 'normal');
    doc.setFontSize(6.8);
    doc.setTextColor(100, 82, 42);
    doc.text(
      `SHA-256: ${formatShortSha256(options.signatureHash, 22)}`,
      x + colWidth / 2,
      metaStartY + 7.6,
      { align: 'center' },
    );
  };

  drawPartySignatureBox({
    x: marginX,
    y: cursorY,
    roleHeading: 'CLIENTE PROPRIETÁRIA (CESSIONÁRIA)',
    fullName: contract.ownerFullName,
    cpf: contract.ownerCpf,
    signedAt: contract.ownerSignedAt,
    signatureDataUrl: contract.ownerSignatureDataUrl,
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
    signatureHash: contract.developerSignatureHashSha256,
    alias: 'developer-signature-png',
  });

  cursorY += sigBoxHeight + 8;

  // Bloco final: Certificado de Autenticidade e Integridade Eletrônica
  const certHeight = 48;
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

  const certLines = [
    `Código de Verificação: ${contractCode}   |   Selado definitivamente em: ${formatCopyrightSignatureDateTime(contract.fullySignedAt)} (America/Porto_Velho)`,
    `Hash SHA-256 do Texto Canônico: ${contract.canonicalTextHashSha256 ?? 'Registrado no banco de dados oficial'}`,
    `Hash SHA-256 do Documento Selado: ${contract.finalDocumentHashSha256 ?? 'Registrado no banco de dados oficial'}`,
    `IP Cliente Proprietária: ${contract.ownerSignatureIp ?? 'Registrado no servidor'}   |   IP Desenvolvedor: ${contract.developerSignatureIp ?? 'Registrado no servidor'}`,
    `SHA-256 Assinatura Mariane: ${formatShortSha256(contract.ownerSignatureHashSha256, 24)}   |   SHA-256 Assinatura Weslei: ${formatShortSha256(contract.developerSignatureHashSha256, 24)}`,
  ];

  doc.setFont('courier', 'normal');
  doc.setFontSize(6.9);
  doc.setTextColor(210, 198, 172);
  let certY = cursorY + 17.5;
  for (const line of certLines) {
    const wrapped = doc.splitTextToSize(sanitizePdfText(line), contentWidth - 10);
    doc.text(wrapped, marginX + 5, certY);
    certY += wrapped.length * 3.8 + 1.4;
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
 * Carrega a Logo Oficial atual (`pdfBrandLogo.ts`), gera o PDF jurídico oficial
 * e inicia o download com nome padronizado.
 * Recusa gerar o arquivo caso o contrato não esteja em `fully_signed`.
 */
export async function generateCopyrightContractPdf(
  contract: CopyrightContractData,
): Promise<string> {
  assertContractReadyForPdf(contract);
  const logoDataUrl = await loadOfficialPdfLogoDataUrl();
  const doc = buildCopyrightContractPdfDocument(contract, logoDataUrl);
  doc.save(COPYRIGHT_CONTRACT_PDF_FILENAME);
  return COPYRIGHT_CONTRACT_PDF_FILENAME;
}
