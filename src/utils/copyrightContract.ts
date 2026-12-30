import type { AdminPendenciesSummary, AdminPendencyRecord } from './adminPendencies.js';

export const COPYRIGHT_CONTRACT_CODE = 'CRT-MQ-2026-0001';

export const COPYRIGHT_CONTRACT_OWNER_USER_ID =
  '036154ee-d65b-47b4-b6c7-237193cf7089';

export const COPYRIGHT_CONTRACT_DEVELOPER_USER_ID =
  '06af441b-2a2d-4fb5-85de-cf23cd59a953';

export const COPYRIGHT_CONTRACT_TITLE =
  'CONTRATO PARTICULAR DE CESSÃO DE DIREITOS PATRIMONIAIS DE SOFTWARE, LICENÇA DE REAPROVEITAMENTO TÉCNICO E SUPORTE TÉCNICO';

export const COPYRIGHT_CONTRACT_OWNER_NAME =
  'Mariane Quintiliano Malaquias da Silva';
export const COPYRIGHT_CONTRACT_OWNER_CPF = '052.084.822-58';
export const COPYRIGHT_CONTRACT_OWNER_CPF_CLEAN = '05208482258';
export const COPYRIGHT_CONTRACT_OWNER_ADDRESS =
  'Rua Rio Grande do Norte, Setor 05, Bairro Setor 05, Ariquemes/RO';
export const COPYRIGHT_CONTRACT_OWNER_PROTECTED_EMAIL =
  'marianequintilianomqdesigner@gmail.com';

export const COPYRIGHT_CONTRACT_DEVELOPER_NAME = 'Weslei Alves Santos';
export const COPYRIGHT_CONTRACT_DEVELOPER_CPF = '059.862.851-74';
export const COPYRIGHT_CONTRACT_DEVELOPER_CPF_CLEAN = '05986285174';
export const COPYRIGHT_CONTRACT_DEVELOPER_MARITAL_STATUS = 'Casado';
export const COPYRIGHT_CONTRACT_DEVELOPER_ADDRESS =
  'Rua Cujubim, nº 2184, Bairro Apoio Social, Ariquemes/RO';

export const COPYRIGHT_CONTRACT_AMOUNT_BRL = 750;
export const COPYRIGHT_CONTRACT_PAYMENT_TERMS = 'Pago à vista';
export const COPYRIGHT_CONTRACT_DATE_ISO = '2026-12-26';
export const COPYRIGHT_CONTRACT_DATE_BR = '26/12/2026';
export const COPYRIGHT_CONTRACT_DATE_LONG = '26 de dezembro de 2026';
export const COPYRIGHT_CONTRACT_FORUM_CITY = 'Ariquemes/RO';
export const COPYRIGHT_CONTRACT_SUPPORT_MONTHS = 24;
export const COPYRIGHT_CONTRACT_SUPPORT_STARTS_ON = '2026-12-26';
export const COPYRIGHT_CONTRACT_SUPPORT_ENDS_ON = '2028-12-26';
export const COPYRIGHT_CONTRACT_SUPPORT_PERIOD_BR = '26/12/2026 a 26/12/2028';

export const COPYRIGHT_CONTRACT_TIMEZONE = 'America/Porto_Velho';

export const COPYRIGHT_CONTRACT_CACHE_INVALIDATION_KEYS = [
  'copyright_contract',
  'pendencies',
  'admin_pendencies',
  'boot',
] as const;

export const COPYRIGHT_CONTRACT_SIGNED_EVENT = 'mq:copyright-contract-signed';
export const OPEN_COPYRIGHT_CONTRACT_EVENT = 'mq:open-copyright-contract';

export type ContractParty = 'owner' | 'developer';
export type CopyrightContractParty = ContractParty;

export type CopyrightContractStatus =
  | 'pending_signatures'
  | 'partially_signed'
  | 'fully_signed';

export interface CopyrightContractViewerCandidate {
  readonly id?: string | null;
  readonly role?: string | null;
  readonly cpf?: string | null;
  readonly email?: string | null;
  readonly fullName?: string | null;
  readonly isActive?: boolean | null;
  readonly accountStatus?: string | null;
  readonly canViewCopyrightContract?: boolean | null;
  readonly copyrightContractParty?: ContractParty | null;
}

export interface CopyrightClause {
  readonly number: string;
  readonly title: string;
  readonly body: string;
}

/** Alias mantido para compatibilidade com módulos anteriores. */
export type CopyrightContractClause = CopyrightClause;

export interface CopyrightContractData {
  readonly contractId: string;
  readonly contractCode: string;
  readonly contractVersion: number;
  readonly contractTitle: string;
  readonly clauses: readonly CopyrightClause[];
  readonly canonicalTextHashSha256: string | null;
  readonly status: CopyrightContractStatus;
  readonly authorized: boolean;
  readonly party: ContractParty;
  readonly viewerParty: ContractParty;
  readonly ownerUserId: string;
  readonly developerUserId: string;
  readonly ownerFullName: string;
  readonly ownerCpf: string;
  readonly ownerAddress: string;
  readonly ownerProtectedEmail: string;
  readonly developerFullName: string;
  readonly developerCpf: string;
  readonly developerMaritalStatus: string;
  readonly developerAddress: string;
  readonly amountBrl: number;
  readonly paymentTerms: string;
  readonly contractDate: string;
  readonly forumCity: string;
  readonly supportMonths: number;
  readonly supportStartsOn: string;
  readonly supportEndsOn: string;
  readonly ownerSignedAt: string | null;
  readonly developerSignedAt: string | null;
  readonly ownerSignatureDataUrl: string | null;
  readonly developerSignatureDataUrl: string | null;
  readonly ownerSignatureName: string | null;
  readonly ownerSignatureCpf: string | null;
  readonly ownerSignatureIp: string | null;
  readonly ownerSignatureUserAgent: string | null;
  readonly ownerSignatureHashSha256: string | null;
  readonly developerSignatureName: string | null;
  readonly developerSignatureCpf: string | null;
  readonly developerSignatureIp: string | null;
  readonly developerSignatureUserAgent: string | null;
  readonly developerSignatureHashSha256: string | null;
  readonly fullySignedAt: string | null;
  readonly finalDocumentHashSha256: string | null;
  readonly ownerPendencySnoozedUntil: string | null;
  readonly developerPendencySnoozedUntil: string | null;
  readonly viewerAlreadySigned: boolean;
  readonly otherPartySigned: boolean;
  readonly viewerPending: boolean;
  readonly canSignNow: boolean;
  readonly ownerNeedsSignatureCompletion: boolean;
  readonly developerNeedsSignatureCompletion: boolean;
  readonly canDownloadPdf: boolean;
  readonly bothSigned: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Alias unificado sem duplicidade entre os módulos de pendências e configurações. */
export type CopyrightContractRecord = CopyrightContractData;

export interface CopyrightContractResponse {
  readonly ok: boolean;
  readonly authorized: boolean;
  readonly viewerParty: ContractParty;
  readonly status: CopyrightContractStatus;
  readonly canSignNow: boolean;
  readonly viewerAlreadySigned: boolean;
  readonly otherPartySigned: boolean;
  readonly canDownloadPdf: boolean;
  readonly contract: CopyrightContractData;
}

/**
 * 11 cláusulas oficiais consolidadas do Contrato Particular de Cessão de Direitos
 * Patrimoniais de Software, Licença de Reaproveitamento Técnico e Suporte Técnico
 * (CRT-MQ-2026-0001).
 * Padrão rigoroso: ZERO símbolo "&" em textos visíveis (sempre "e").
 */
export const COPYRIGHT_CONTRACT_CLAUSES: readonly CopyrightClause[] = [
  {
    number: 'PRIMEIRA',
    title: 'CLÁUSULA PRIMEIRA — DA QUALIFICAÇÃO DAS PARTES',
    body: 'Pelo presente instrumento particular, de um lado, como CEDENTE e DESENVOLVEDOR, Weslei Alves Santos, brasileiro, casado, portador do CPF nº 059.862.851-74, residente e domiciliado na Rua Cujubim, nº 2184, Bairro Apoio Social, Ariquemes/RO; e, de outro lado, como CESSIONÁRIA e PROPRIETÁRIA, Mariane Quintiliano Malaquias da Silva, brasileira, portadora do CPF nº 052.084.822-58, residente e domiciliada na Rua Rio Grande do Norte, Setor 05, Bairro Setor 05, Ariquemes/RO, titular do e-mail oficial marianequintilianomqdesigner@gmail.com. As partes têm entre si justas, certas e contratadas as cláusulas seguintes.',
  },
  {
    number: 'SEGUNDA',
    title: 'CLÁUSULA SEGUNDA — DO OBJETO E ESCOPO DO SISTEMA',
    body: 'O CEDENTE cede à CESSIONÁRIA os direitos patrimoniais de uso, exploração comercial e propriedade da instância personalizada da plataforma web, PWA, mobile e desktop denominada "Mariane Quintiliano - Nail Designer", incluindo seu código-fonte entregue, bases configuradas, identidade visual aplicada e conteúdos do estúdio, nos termos da Lei nº 9.609/1998 (Lei de Software) e da Lei nº 9.610/1998 (Lei de Direitos Autorais).',
  },
  {
    number: 'TERCEIRA',
    title: 'CLÁUSULA TERCEIRA — DO PREÇO, FORMA DE PAGAMENTO E QUITAÇÃO',
    body: 'Pela cessão ora formalizada, a CESSIONÁRIA pagou ao CEDENTE o valor total de R$ 750,00 (setecentos e cinquenta reais), à vista, conferindo plena, rasa e irrevogável quitação mediante a efetiva compensação e confirmação do pagamento, nada mais havendo a reclamar quanto ao preço do objeto deste contrato.',
  },
  {
    number: 'QUARTA',
    title:
      'CLÁUSULA QUARTA — DA PROPRIEDADE INTELECTUAL EXCLUSIVA DA MARCA E PROIBIÇÕES AO DESENVOLVEDOR',
    body: 'A titularidade exclusiva sobre o nome "Mariane Quintiliano - Nail Designer", o nome Mariane Quintiliano, a marca nominal, a logomarca oficial do sistema, a identidade visual nominativa, o e-mail oficial marianequintilianomqdesigner@gmail.com e toda a base de dados do estúdio pertence integralmente à CESSIONÁRIA. Fica expressamente PROIBIDO ao DESENVOLVEDOR utilizar o referido nome, a logomarca ou o e-mail oficial em qualquer outro trabalho, projeto, produto ou apresentação comercial, bem como utilizar quaisquer dados cadastrais, financeiros ou pessoais de clientes do estúdio fora do escopo desta cessão.',
  },
  {
    number: 'QUINTA',
    title:
      'CLÁUSULA QUINTA — DA AUTORIZAÇÃO EXPRESSA DE REAPROVEITAMENTO DA ESTRUTURA, CORES E FIGMA PELO DESENVOLVEDOR',
    body: 'A CESSIONÁRIA concede autorização expressa e irrevogável para que o DESENVOLVEDOR utilize livremente a estrutura técnica do sistema, a arquitetura de software, os módulos-base, o código de reutilização genérica, a paleta de cores e o projeto ou protótipo desenvolvido no Figma como base para outros trabalhos, clientes ou projetos comerciais futuros, desde que respeitadas integralmente as proibições da Cláusula Quarta quanto ao nome, à logomarca e ao e-mail oficial da PROPRIETÁRIA.',
  },
  {
    number: 'SEXTA',
    title:
      'CLÁUSULA SEXTA — DO SUPORTE TÉCNICO POR 24 MESES E CONDIÇÕES APÓS O PRAZO',
    body: 'O DESENVOLVEDOR prestará suporte técnico à CESSIONÁRIA pelo prazo de 24 (vinte e quatro) meses, contados de 26 de dezembro de 2026 até 26 de dezembro de 2028 (26/12/2026 a 26/12/2028), abrangendo manutenção corretiva e orientação operacional do sistema entregue. Após o encerramento desse período, a partir de 27 de dezembro de 2028, ficará a exclusivo critério do DESENVOLVEDOR decidir se passará a cobrar ou não pelos serviços de suporte técnico ou por novas evoluções, mediante orçamento e concordância prévia entre as partes.',
  },
  {
    number: 'SÉTIMA',
    title:
      'CLÁUSULA SÉTIMA — DA INFRAESTRUTURA, HOSPEDAGEM E SERVIÇOS DE TERCEIROS',
    body: 'O sistema opera atualmente em planos gratuitos de terceiros, notadamente Supabase e Vercel. Eventuais mudanças de políticas desses fornecedores, contratação futura de planos pagos, domínios próprios ou migrações de infraestrutura ficam sob responsabilidade e decisão da PROPRIETÁRIA, não gerando obrigação adicional automática ao DESENVOLVEDOR além do suporte previsto na Cláusula Sexta.',
  },
  {
    number: 'OITAVA',
    title:
      'CLÁUSULA OITAVA — DA CONFIDENCIALIDADE, PRIVACIDADE, LGPD E CONTROLE DE ACESSO ADMINISTRATIVO',
    body: 'As partes obrigam-se à conformidade integral com a Lei nº 13.709/2018 (Lei Geral de Proteção de Dados Pessoais — LGPD), mantendo sigilo absoluto sobre dados de clientes, agenda, caixa e operação do estúdio. A PROPRIETÁRIA detém autonomia plena para gerenciar, conceder ou desativar o acesso administrativo do DESENVOLVEDOR a qualquer momento após a entrega e a assinatura; desativada a conta administrativa, o acesso ao portal é encerrado de imediato, recomendando-se ao DESENVOLVEDOR guardar sua cópia assinada em PDF.',
  },
  {
    number: 'NONA',
    title:
      'CLÁUSULA NONA — DA VALIDADE JURÍDICA DA ASSINATURA ELETRÔNICA E INTEGRIDADE',
    body: 'As partes reconhecem a validade jurídica e a força probante da assinatura eletrônica aposta neste portal, nos termos do artigo 10, parágrafo 2º, da Medida Provisória nº 2.200-2/2001 e da Lei nº 14.063/2020, com registro imutável de identidade autenticada, CPF da parte signatária, traço de assinatura digital, data e hora oficial no fuso de Rondônia, endereço IP, navegador e hash criptográfico SHA-256 do documento e de cada assinatura.',
  },
  {
    number: 'DÉCIMA',
    title: 'CLÁUSULA DÉCIMA — DA IRREVOGABILIDADE, VINCULAÇÃO E DISPOSIÇÕES GERAIS',
    body: 'Nos termos do Código Civil Brasileiro (Lei nº 10.406/2002), este contrato tem caráter irrevogável e irretratável, obrigando as partes, seus herdeiros e sucessores ao fiel cumprimento de todas as cláusulas. Eventual nulidade parcial de qualquer dispositivo não invalida as demais cláusulas, que permanecem em pleno vigor.',
  },
  {
    number: 'DÉCIMA PRIMEIRA',
    title: 'CLÁUSULA DÉCIMA PRIMEIRA — DO FORO',
    body: 'Para dirimir quaisquer dúvidas ou controvérsias oriundas deste contrato, as partes elegem o Foro da Comarca de Ariquemes, Estado de Rondônia (Ariquemes/RO), renunciando expressamente a qualquer outro, por mais privilegiado que seja.',
  },
];

function cleanDigits(value: string | null | undefined): string {
  return String(value ?? '').replace(/\D/g, '');
}

function normalizeIdentityName(value: string | null | undefined): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function pickNonEmptyString(...values: readonly unknown[]): string | null {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }
  }
  return null;
}

function formatClauseHeading(rawNumber: string, rawTitle: string): string {
  const title = rawTitle.trim();
  if (/^cl[aá]usula\b/i.test(title)) {
    return title;
  }
  const num = rawNumber.trim();
  return num ? `CLÁUSULA ${num} — ${title}` : title;
}

function normalizeClausesList(rawClauses: unknown): readonly CopyrightClause[] {
  if (!Array.isArray(rawClauses) || rawClauses.length === 0) {
    return COPYRIGHT_CONTRACT_CLAUSES;
  }
  const parsed: CopyrightClause[] = [];
  for (let i = 0; i < rawClauses.length; i += 1) {
    const entry = rawClauses[i];
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    const number = String(item.number ?? i + 1).trim();
    const rawTitle = typeof item.title === 'string' ? item.title.trim() : '';
    const rawBody = typeof item.body === 'string' ? item.body.trim() : '';
    if (!rawTitle || !rawBody) continue;
    parsed.push({
      number,
      title: formatClauseHeading(number, rawTitle).replace(/\s*&\s*/g, ' e '),
      body: rawBody.replace(/\s*&\s*/g, ' e '),
    });
  }
  // Preserva a versão oficial acentuada quando o banco devolve exatamente as 11 cláusulas padrão sem acento
  if (parsed.length === COPYRIGHT_CONTRACT_CLAUSES.length) {
    const firstIsAsciiSeed =
      parsed[0].title.includes('QUALIFICACAO') &&
      !parsed[0].title.includes('QUALIFICAÇÃO');
    if (firstIsAsciiSeed) {
      return COPYRIGHT_CONTRACT_CLAUSES;
    }
  }
  return parsed.length > 0 ? parsed : COPYRIGHT_CONTRACT_CLAUSES;
}

/**
 * Formata data e hora oficial de assinatura no fuso de Rondônia (America/Porto_Velho):
 * ex.: "26/12/2026 às 14:35"
 */
export function formatCopyrightSignatureDateTime(
  iso: string | null | undefined,
): string {
  if (!iso) return 'Pendente de assinatura';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return 'Assinado eletronicamente';
  try {
    const datePart = new Intl.DateTimeFormat('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      timeZone: COPYRIGHT_CONTRACT_TIMEZONE,
    }).format(parsed);
    const timePart = new Intl.DateTimeFormat('pt-BR', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: COPYRIGHT_CONTRACT_TIMEZONE,
    }).format(parsed);
    return `${datePart} às ${timePart}`;
  } catch {
    return parsed.toLocaleString('pt-BR');
  }
}

export function formatShortSha256(
  hash: string | null | undefined,
  visibleChars = 16,
): string {
  const clean = String(hash ?? '').trim();
  if (!clean) return 'Aguardando selo criptográfico';
  if (clean.length <= visibleChars) return clean;
  return `${clean.slice(0, visibleChars)}...`;
}

export function formatCurrencyBrl(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : COPYRIGHT_CONTRACT_AMOUNT_BRL;
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  }).format(safe);
}

/**
 * Resolve se o usuário autenticado é parte exclusiva do Contrato de Direitos Autorais:
 * - 'owner' (Mariane Quintiliano Malaquias da Silva)
 * - 'developer' (Weslei Alves Santos, enquanto conta admin ativa)
 * - null para clientes, contas desativadas e qualquer outro administrador convidado.
 *
 * Espelha integralmente `public.resolve_copyright_contract_party()` no Supabase.
 */
export function resolveCopyrightContractPartyForUser(
  user: CopyrightContractViewerCandidate | null | undefined,
): ContractParty | null {
  if (!user) return null;

  const role = String(user.role ?? '')
    .trim()
    .toLowerCase();
  if (role !== 'owner' && role !== 'admin') {
    return null;
  }

  if (user.isActive === false) return null;
  if (
    user.accountStatus &&
    String(user.accountStatus).trim().toLowerCase() !== 'active'
  ) {
    return null;
  }

  if (user.canViewCopyrightContract === false) {
    return null;
  }

  if (
    user.copyrightContractParty === 'owner' ||
    user.copyrightContractParty === 'developer'
  ) {
    return user.copyrightContractParty;
  }

  const userId = String(user.id ?? '').trim();
  const cleanCpf = cleanDigits(user.cpf);
  const cleanEmail = String(user.email ?? '')
    .trim()
    .toLowerCase();
  const normName = normalizeIdentityName(user.fullName);

  if (
    userId === COPYRIGHT_CONTRACT_OWNER_USER_ID ||
    role === 'owner' ||
    cleanCpf === COPYRIGHT_CONTRACT_OWNER_CPF_CLEAN ||
    cleanEmail === COPYRIGHT_CONTRACT_OWNER_PROTECTED_EMAIL
  ) {
    return 'owner';
  }

  if (
    role === 'admin' &&
    (userId === COPYRIGHT_CONTRACT_DEVELOPER_USER_ID ||
      cleanCpf === COPYRIGHT_CONTRACT_DEVELOPER_CPF_CLEAN ||
      normName === 'weslei alves santos')
  ) {
    return 'developer';
  }

  return null;
}

export function canViewCopyrightContract(
  user: CopyrightContractViewerCandidate | null | undefined,
): boolean {
  return resolveCopyrightContractPartyForUser(user) !== null;
}

export function normalizeCopyrightContractPayload(
  raw: Record<string, unknown>,
  fallbackParty: ContractParty = 'owner',
): CopyrightContractRecord {
  const nestedContract =
    raw.contract && typeof raw.contract === 'object'
      ? (raw.contract as Record<string, unknown>)
      : {};
  const merged: Record<string, unknown> = {
    ...nestedContract,
    ...raw,
  };

  const rawParty = String(
    merged.viewer_party ?? merged.viewerParty ?? merged.party ?? fallbackParty,
  )
    .trim()
    .toLowerCase();
  const party: ContractParty = rawParty === 'developer' ? 'developer' : 'owner';

  const ownerSignedAt = pickNonEmptyString(
    merged.owner_signed_at,
    merged.ownerSignedAt,
  );
  const developerSignedAt = pickNonEmptyString(
    merged.developer_signed_at,
    merged.developerSignedAt,
  );

  const bothSigned = Boolean(ownerSignedAt && developerSignedAt);
  const computedStatus: CopyrightContractStatus = bothSigned
    ? 'fully_signed'
    : ownerSignedAt || developerSignedAt
      ? 'partially_signed'
      : 'pending_signatures';

  const rawStatus = String(merged.status ?? '').trim().toLowerCase();
  const status: CopyrightContractStatus =
    bothSigned
      ? 'fully_signed'
      : rawStatus === 'partially_signed' || rawStatus === 'pending_signatures'
        ? rawStatus
        : computedStatus;

  const viewerAlreadySigned =
    typeof merged.viewer_already_signed === 'boolean'
      ? merged.viewer_already_signed
      : party === 'owner'
        ? ownerSignedAt !== null
        : developerSignedAt !== null;

  const otherPartySigned =
    typeof merged.other_party_signed === 'boolean'
      ? merged.other_party_signed
      : party === 'owner'
        ? developerSignedAt !== null
        : ownerSignedAt !== null;

  const ownerNeedsSignatureCompletion =
    typeof merged.owner_needs_signature_completion === 'boolean'
      ? merged.owner_needs_signature_completion
      : ownerSignedAt !== null &&
        (pickNonEmptyString(
          merged.owner_signature_data_url,
          merged.ownerSignatureDataUrl,
        ) === null ||
          pickNonEmptyString(
            merged.owner_signature_hash_sha256,
            merged.owner_signature_sha256,
            merged.ownerSignatureHashSha256,
          ) === null);
  const developerNeedsSignatureCompletion =
    typeof merged.developer_needs_signature_completion === 'boolean'
      ? merged.developer_needs_signature_completion
      : developerSignedAt !== null &&
        (pickNonEmptyString(
          merged.developer_signature_data_url,
          merged.developerSignatureDataUrl,
        ) === null ||
          pickNonEmptyString(
            merged.developer_signature_hash_sha256,
            merged.developer_signature_sha256,
            merged.developerSignatureHashSha256,
          ) === null);
  const viewerNeedsSignatureCompletion =
    party === 'owner'
      ? ownerNeedsSignatureCompletion
      : developerNeedsSignatureCompletion;

  const viewerPending = !viewerAlreadySigned || viewerNeedsSignatureCompletion;

  const canSignNow =
    viewerNeedsSignatureCompletion ||
    (typeof merged.can_sign_now === 'boolean'
      ? merged.can_sign_now && !viewerAlreadySigned
      : status !== 'fully_signed' && !viewerAlreadySigned);

  const canDownloadPdf = status === 'fully_signed' && bothSigned;

  const rawAmount = Number(merged.amount_brl ?? merged.amountBrl);
  const amountBrl =
    Number.isFinite(rawAmount) && rawAmount > 0
      ? rawAmount
      : COPYRIGHT_CONTRACT_AMOUNT_BRL;

  const rawSupportMonths = Number(
    merged.support_months ?? merged.supportMonths,
  );
  const supportMonths =
    Number.isFinite(rawSupportMonths) && rawSupportMonths > 0
      ? Math.round(rawSupportMonths)
      : COPYRIGHT_CONTRACT_SUPPORT_MONTHS;

  const rawTitle = pickNonEmptyString(
    merged.contract_title,
    merged.contractTitle,
  );
  const contractTitle =
    rawTitle && rawTitle.includes('CESSÃO')
      ? rawTitle.replace(/\s*&\s*/g, ' e ')
      : COPYRIGHT_CONTRACT_TITLE;

  const rawPaymentTerms = pickNonEmptyString(
    merged.payment_terms,
    merged.paymentTerms,
  );
  const paymentTerms =
    rawPaymentTerms && rawPaymentTerms.toLowerCase() === 'pago a vista'
      ? COPYRIGHT_CONTRACT_PAYMENT_TERMS
      : rawPaymentTerms ?? COPYRIGHT_CONTRACT_PAYMENT_TERMS;

  return {
    contractId: String(
      merged.contract_id ?? merged.contractId ?? merged.id ?? '',
    ),
    contractCode: String(
      merged.contract_code ?? merged.contractCode ?? COPYRIGHT_CONTRACT_CODE,
    ),
    contractVersion: Number(
      merged.contract_version ?? merged.contractVersion ?? 1,
    ) || 1,
    contractTitle,
    clauses: normalizeClausesList(merged.contract_clauses ?? merged.clauses),
    canonicalTextHashSha256: pickNonEmptyString(
      merged.canonical_text_hash_sha256,
      merged.canonical_text_sha256,
      merged.canonicalTextHashSha256,
    ),
    status,
    authorized: merged.authorized !== false,
    party,
    viewerParty: party,
    ownerUserId: String(
      merged.owner_user_id ??
        merged.ownerUserId ??
        COPYRIGHT_CONTRACT_OWNER_USER_ID,
    ),
    developerUserId: String(
      merged.developer_user_id ??
        merged.developerUserId ??
        COPYRIGHT_CONTRACT_DEVELOPER_USER_ID,
    ),
    ownerFullName: String(
      merged.owner_full_name ??
        merged.ownerFullName ??
        COPYRIGHT_CONTRACT_OWNER_NAME,
    ),
    ownerCpf: String(
      merged.owner_cpf ?? merged.ownerCpf ?? COPYRIGHT_CONTRACT_OWNER_CPF,
    ),
    ownerAddress: String(
      merged.owner_address ??
        merged.ownerAddress ??
        COPYRIGHT_CONTRACT_OWNER_ADDRESS,
    ),
    ownerProtectedEmail: String(
      merged.owner_protected_email ??
        merged.ownerProtectedEmail ??
        COPYRIGHT_CONTRACT_OWNER_PROTECTED_EMAIL,
    ),
    developerFullName: String(
      merged.developer_full_name ??
        merged.developerFullName ??
        COPYRIGHT_CONTRACT_DEVELOPER_NAME,
    ),
    developerCpf: String(
      merged.developer_cpf ??
        merged.developerCpf ??
        COPYRIGHT_CONTRACT_DEVELOPER_CPF,
    ),
    developerMaritalStatus: String(
      merged.developer_marital_status ??
        merged.developerMaritalStatus ??
        COPYRIGHT_CONTRACT_DEVELOPER_MARITAL_STATUS,
    ),
    developerAddress: String(
      merged.developer_address ??
        merged.developerAddress ??
        COPYRIGHT_CONTRACT_DEVELOPER_ADDRESS,
    ).replace('n°', 'nº'),
    amountBrl,
    paymentTerms,
    contractDate: String(
      merged.contract_date ?? merged.contractDate ?? COPYRIGHT_CONTRACT_DATE_ISO,
    ),
    forumCity: String(
      merged.forum_city ?? merged.forumCity ?? COPYRIGHT_CONTRACT_FORUM_CITY,
    ),
    supportMonths,
    supportStartsOn: String(
      merged.support_starts_on ??
        merged.supportStartsOn ??
        COPYRIGHT_CONTRACT_SUPPORT_STARTS_ON,
    ),
    supportEndsOn: String(
      merged.support_ends_on ??
        merged.supportEndsOn ??
        COPYRIGHT_CONTRACT_SUPPORT_ENDS_ON,
    ),
    ownerSignedAt,
    developerSignedAt,
    ownerSignatureDataUrl: pickNonEmptyString(
      merged.owner_signature_data_url,
      merged.ownerSignatureDataUrl,
    ),
    developerSignatureDataUrl: pickNonEmptyString(
      merged.developer_signature_data_url,
      merged.developerSignatureDataUrl,
    ),
    ownerSignatureName: pickNonEmptyString(
      merged.owner_signature_name,
      merged.ownerSignatureName,
    ),
    ownerSignatureCpf: pickNonEmptyString(
      merged.owner_signature_cpf,
      merged.ownerSignatureCpf,
    ),
    ownerSignatureIp: pickNonEmptyString(
      merged.owner_signature_ip,
      merged.owner_signed_ip,
      merged.ownerSignatureIp,
    ),
    ownerSignatureUserAgent: pickNonEmptyString(
      merged.owner_signature_user_agent,
      merged.ownerSignatureUserAgent,
    ),
    ownerSignatureHashSha256: pickNonEmptyString(
      merged.owner_signature_hash_sha256,
      merged.owner_signature_sha256,
      merged.ownerSignatureHashSha256,
    ),
    developerSignatureName: pickNonEmptyString(
      merged.developer_signature_name,
      merged.developerSignatureName,
    ),
    developerSignatureCpf: pickNonEmptyString(
      merged.developer_signature_cpf,
      merged.developerSignatureCpf,
    ),
    developerSignatureIp: pickNonEmptyString(
      merged.developer_signature_ip,
      merged.developer_signed_ip,
      merged.developerSignatureIp,
    ),
    developerSignatureUserAgent: pickNonEmptyString(
      merged.developer_signature_user_agent,
      merged.developerSignatureUserAgent,
    ),
    developerSignatureHashSha256: pickNonEmptyString(
      merged.developer_signature_hash_sha256,
      merged.developer_signature_sha256,
      merged.developerSignatureHashSha256,
    ),
    fullySignedAt: pickNonEmptyString(
      merged.fully_signed_at,
      merged.sealed_at,
      merged.fullySignedAt,
      bothSigned
        ? ownerSignedAt && developerSignedAt
          ? ownerSignedAt >= developerSignedAt
            ? ownerSignedAt
            : developerSignedAt
          : null
        : null,
    ),
    finalDocumentHashSha256: pickNonEmptyString(
      merged.final_document_hash_sha256,
      merged.sealed_document_sha256,
      merged.finalDocumentHashSha256,
    ),
    ownerPendencySnoozedUntil: pickNonEmptyString(
      merged.owner_pendency_snoozed_until,
      merged.ownerPendencySnoozedUntil,
    ),
    developerPendencySnoozedUntil: pickNonEmptyString(
      merged.developer_pendency_snoozed_until,
      merged.developerPendencySnoozedUntil,
    ),
    viewerAlreadySigned,
    otherPartySigned,
    viewerPending,
    canSignNow,
    ownerNeedsSignatureCompletion,
    developerNeedsSignatureCompletion,
    canDownloadPdf,
    bothSigned,
    createdAt: String(
      merged.created_at ?? merged.createdAt ?? new Date().toISOString(),
    ),
    updatedAt: String(
      merged.updated_at ?? merged.updatedAt ?? new Date().toISOString(),
    ),
  };
}

/**
 * Ordena pendências mantendo sempre a assinatura do Contrato de Direitos Autorais no topo.
 */
export function sortPendenciesWithCopyrightFirst(
  items: readonly AdminPendencyRecord[],
): AdminPendencyRecord[] {
  return [...items].sort((a, b) => {
    const aIsCopy = a.pendencyType === 'copyright_contract_signature' ? 0 : 1;
    const bIsCopy = b.pendencyType === 'copyright_contract_signature' ? 0 : 1;
    return aIsCopy - bIsCopy;
  });
}

/**
 * Remove imediatamente o item `copyright_contract_signature` do resumo em memória
 * assim que a parte logada concluir sua assinatura, decrementando `totalOpen` e `visibleNowCount`.
 */
export function removeCopyrightPendencyFromSummary(
  summary: AdminPendenciesSummary | null,
): AdminPendenciesSummary | null {
  if (!summary) return null;

  const isCopy = (item: AdminPendencyRecord) =>
    item.pendencyType === 'copyright_contract_signature';

  const hadInAll = summary.allPendencies.some(isCopy);
  const hadInModal = (summary.modalItems ?? summary.dueAlerts).some(isCopy);
  if (!hadInAll && !hadInModal) {
    return summary;
  }

  const nextAll = summary.allPendencies.filter((item) => !isCopy(item));
  const nextDue = summary.dueAlerts.filter((item) => !isCopy(item));
  const nextModal = (summary.modalItems ?? summary.dueAlerts).filter(
    (item) => !isCopy(item),
  );
  const nextTotalOpen = Math.max(
    nextAll.length,
    (summary.totalOpen ?? summary.allPendencies.length) - (hadInAll ? 1 : 0),
  );
  const nextVisibleNow = Math.max(
    nextModal.length,
    (summary.visibleNowCount ?? nextModal.length) - (hadInModal ? 1 : 0),
  );

  return {
    ...summary,
    allPendencies: nextAll,
    dueAlerts: nextDue,
    modalItems: nextModal,
    totalOpen: nextTotalOpen,
    visibleNowCount: nextVisibleNow,
    shouldOpenModal: nextModal.length > 0,
  };
}
