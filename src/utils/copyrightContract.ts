import type { AdminPendenciesSummary, AdminPendencyRecord } from './adminPendencies.js';

export const COPYRIGHT_CONTRACT_CODE = 'CRT-MQ-2026-0001';

export const COPYRIGHT_CONTRACT_OWNER_USER_ID =
  '036154ee-d65b-47b4-b6c7-237193cf7089';

export const COPYRIGHT_CONTRACT_DEVELOPER_USER_ID =
  '06af441b-2a2d-4fb5-85de-cf23cd59a953';

export const COPYRIGHT_CONTRACT_CACHE_INVALIDATION_KEYS = [
  'copyright_contract',
  'pendencies',
  'admin_pendencies',
  'boot',
] as const;

export const COPYRIGHT_CONTRACT_SIGNED_EVENT = 'mq:copyright-contract-signed';
export const OPEN_COPYRIGHT_CONTRACT_EVENT = 'mq:open-copyright-contract';

export type CopyrightContractParty = 'owner' | 'developer';

export interface CopyrightContractViewerCandidate {
  readonly id?: string | null;
  readonly role?: string | null;
  readonly isActive?: boolean | null;
  readonly accountStatus?: string | null;
}

export interface CopyrightContractRecord {
  readonly contractId: string;
  readonly contractCode: string;
  readonly party: CopyrightContractParty;
  readonly ownerUserId: string;
  readonly developerUserId: string;
  readonly ownerFullName: string;
  readonly developerFullName: string;
  readonly ownerSignedAt: string | null;
  readonly developerSignedAt: string | null;
  readonly ownerSignatureDataUrl: string | null;
  readonly developerSignatureDataUrl: string | null;
  readonly ownerPendencySnoozedUntil: string | null;
  readonly developerPendencySnoozedUntil: string | null;
  readonly viewerPending: boolean;
  readonly canSignNow: boolean;
  readonly bothSigned: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CopyrightContractClause {
  readonly number: number;
  readonly title: string;
  readonly body: string;
}

/**
 * 11 cláusulas oficiais do Contrato de Direitos Autorais do Sistema (CRT-MQ-2026-0001).
 * Padrão rigoroso: ZERO símbolo "&" em textos visíveis (sempre "e").
 */
export const COPYRIGHT_CONTRACT_CLAUSES: readonly CopyrightContractClause[] = [
  {
    number: 1,
    title: 'Cláusula 1 — Objeto do Contrato',
    body: 'O presente instrumento estabelece os termos de licença de uso, propriedade intelectual e direitos autorais da plataforma digital "Mariane Quintiliano - Nail Designer", incluindo interface web, aplicativo PWA, motor de agendamento, módulos financeiros, relatórios, notificações e automações.',
  },
  {
    number: 2,
    title: 'Cláusula 2 — Identificação das Partes',
    body: 'Figuraram como partes exclusivas deste instrumento: Mariane Quintiliano Malaquias da Silva, na qualidade de Proprietária do Estúdio e Contratante, e Weslei Alves Santos, na qualidade de Autor e Desenvolvedor Responsável pelo código-fonte e arquitetura técnica.',
  },
  {
    number: 3,
    title: 'Cláusula 3 — Titularidade dos Direitos Autorais',
    body: 'Nos termos da Lei de Direitos Autorais (Lei n. 9.610/1998) e da Lei de Software (Lei n. 9.609/1998), o código-fonte, a arquitetura de software, os algoritmos, as bibliotecas internas e os componentes estruturais permanecem sob titularidade autoral do Desenvolvedor.',
  },
  {
    number: 4,
    title: 'Cláusula 4 — Licença de Uso Exclusiva da Operação',
    body: 'Fica concedida à Proprietária licença de uso contínuo, exclusivo para a operação comercial do estúdio Mariane Quintiliano - Nail Designer, abrangendo gestão de agenda, clientes, atendimentos, caixa, estoque, relatórios e portal de reservas.',
  },
  {
    number: 5,
    title: 'Cláusula 5 — Propriedade da Marca e dos Dados do Estúdio',
    body: 'A marca, o logotipo oficial, a identidade visual institucional, as fotografias de serviços e toda a base de dados de clientes, agendamentos e registros financeiros pertencem integralmente à Proprietária do Estúdio.',
  },
  {
    number: 6,
    title: 'Cláusula 6 — Restrições de Redistribuição e Cessão',
    body: 'É vedada a revenda, sublicenciamento, cópia integral do código-fonte ou cessão da plataforma a terceiros sem autorização prévia e expressa por escrito das partes signatárias.',
  },
  {
    number: 7,
    title: 'Cláusula 7 — Proteção de Dados e Conformidade LGPD',
    body: 'Ambas as partes comprometem-se a tratar os dados pessoais armazenados na plataforma em estrita observância à Lei Geral de Proteção de Dados (Lei n. 13.709/2018), mantendo sigilo, isolamento de acesso e integridade dos registros.',
  },
  {
    number: 8,
    title: 'Cláusula 8 — Integridade, Manutenção e Evolução',
    body: 'Atualizações evolutivas, correções preventivas, melhorias de desempenho e rotinas de segurança serão conduzidas de forma coordenada, preservando a continuidade operacional e os backups oficiais do estúdio.',
  },
  {
    number: 9,
    title: 'Cláusula 9 — Validade da Assinatura Eletrônica',
    body: 'As partes reconhecem a plena validade jurídica, autenticidade e integridade das assinaturas eletrônicas registradas nesta plataforma mediante autenticação individual de conta e registro imutável de data e hora no banco de dados.',
  },
  {
    number: 10,
    title: 'Cláusula 10 — Imutabilidade e Emissão do Documento Oficial',
    body: 'Cada assinatura registrada torna-se definitiva e imutável. A exportação do documento oficial consolidado em PDF com o logotipo da marca é liberada automaticamente após a conclusão das assinaturas de ambas as partes.',
  },
  {
    number: 11,
    title: 'Cláusula 11 — Vigência e Foro',
    body: 'Este instrumento entra em vigor na data de sua formalização eletrônica por prazo indeterminado, elegendo-se o foro da comarca do estúdio para dirimir quaisquer questões oriundas de sua interpretação ou cumprimento.',
  },
];

/**
 * Resolve se o usuário autenticado é parte exclusiva do Contrato de Direitos Autorais:
 * - 'owner' (Mariane Quintiliano)
 * - 'developer' (Weslei Alves Santos, enquanto conta admin ativa)
 * - null para clientes e para qualquer outro administrador convidado.
 */
export function resolveCopyrightContractPartyForUser(
  user: CopyrightContractViewerCandidate | null | undefined,
): CopyrightContractParty | null {
  if (!user) return null;
  const role = String(user.role ?? '')
    .trim()
    .toLowerCase();
  if (role === 'client' || !role) {
    return null;
  }

  const userId = String(user.id ?? '').trim();

  if (
    userId === COPYRIGHT_CONTRACT_OWNER_USER_ID ||
    role === 'owner'
  ) {
    return 'owner';
  }

  if (
    userId === COPYRIGHT_CONTRACT_DEVELOPER_USER_ID &&
    role === 'admin'
  ) {
    if (user.isActive === false) return null;
    if (
      user.accountStatus &&
      String(user.accountStatus).trim().toLowerCase() !== 'active'
    ) {
      return null;
    }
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
  fallbackParty: CopyrightContractParty = 'owner',
): CopyrightContractRecord {
  const rawParty = String(raw.party ?? fallbackParty)
    .trim()
    .toLowerCase();
  const party: CopyrightContractParty =
    rawParty === 'developer' ? 'developer' : 'owner';

  const ownerSignedAt =
    typeof raw.owner_signed_at === 'string' && raw.owner_signed_at.trim()
      ? raw.owner_signed_at
      : typeof raw.ownerSignedAt === 'string' && raw.ownerSignedAt.trim()
        ? raw.ownerSignedAt
        : null;

  const developerSignedAt =
    typeof raw.developer_signed_at === 'string' && raw.developer_signed_at.trim()
      ? raw.developer_signed_at
      : typeof raw.developerSignedAt === 'string' && raw.developerSignedAt.trim()
        ? raw.developerSignedAt
        : null;

  const viewerPending =
    typeof raw.viewer_pending === 'boolean'
      ? raw.viewer_pending
      : party === 'owner'
        ? ownerSignedAt === null
        : developerSignedAt === null;

  const bothSigned = Boolean(ownerSignedAt && developerSignedAt);

  return {
    contractId: String(raw.contract_id ?? raw.contractId ?? raw.id ?? ''),
    contractCode: String(
      raw.contract_code ?? raw.contractCode ?? COPYRIGHT_CONTRACT_CODE,
    ),
    party,
    ownerUserId: String(
      raw.owner_user_id ?? raw.ownerUserId ?? COPYRIGHT_CONTRACT_OWNER_USER_ID,
    ),
    developerUserId: String(
      raw.developer_user_id ??
        raw.developerUserId ??
        COPYRIGHT_CONTRACT_DEVELOPER_USER_ID,
    ),
    ownerFullName: String(
      raw.owner_full_name ??
        raw.ownerFullName ??
        'Mariane Quintiliano Malaquias da Silva',
    ),
    developerFullName: String(
      raw.developer_full_name ??
        raw.developerFullName ??
        'Weslei Alves Santos',
    ),
    ownerSignedAt,
    developerSignedAt,
    ownerSignatureDataUrl:
      typeof raw.owner_signature_data_url === 'string'
        ? raw.owner_signature_data_url
        : typeof raw.ownerSignatureDataUrl === 'string'
          ? raw.ownerSignatureDataUrl
          : null,
    developerSignatureDataUrl:
      typeof raw.developer_signature_data_url === 'string'
        ? raw.developer_signature_data_url
        : typeof raw.developerSignatureDataUrl === 'string'
          ? raw.developerSignatureDataUrl
          : null,
    ownerPendencySnoozedUntil:
      typeof raw.owner_pendency_snoozed_until === 'string'
        ? raw.owner_pendency_snoozed_until
        : null,
    developerPendencySnoozedUntil:
      typeof raw.developer_pendency_snoozed_until === 'string'
        ? raw.developer_pendency_snoozed_until
        : null,
    viewerPending,
    canSignNow: viewerPending,
    bothSigned,
    createdAt: String(raw.created_at ?? raw.createdAt ?? new Date().toISOString()),
    updatedAt: String(raw.updated_at ?? raw.updatedAt ?? new Date().toISOString()),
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
