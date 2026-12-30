import { apiFetch } from '../lib/apiFetch';
import { bootstrapSupabaseClient, getSupabaseClient } from '../lib/supabase';
import {
  getSmartCacheEntry,
  invalidateSmartCache,
  setSmartCache,
} from '../store/smartDataCache';
import { invalidateQueryCache } from '../utils/queryCache';
import {
  COPYRIGHT_CONTRACT_AMOUNT_BRL,
  COPYRIGHT_CONTRACT_CACHE_INVALIDATION_KEYS,
  COPYRIGHT_CONTRACT_CLAUSES,
  COPYRIGHT_CONTRACT_CODE,
  COPYRIGHT_CONTRACT_DATE_ISO,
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
  COPYRIGHT_CONTRACT_SIGNED_EVENT,
  COPYRIGHT_CONTRACT_SUPPORT_ENDS_ON,
  COPYRIGHT_CONTRACT_SUPPORT_MONTHS,
  COPYRIGHT_CONTRACT_SUPPORT_STARTS_ON,
  COPYRIGHT_CONTRACT_TITLE,
  normalizeCopyrightContractPayload,
  OPEN_COPYRIGHT_CONTRACT_EVENT,
  type ContractParty,
  type CopyrightClause,
  type CopyrightContractData,
  type CopyrightContractParty,
  type CopyrightContractRecord,
  type CopyrightContractResponse,
  type CopyrightContractStatus,
} from '../utils/copyrightContract';
import { ADMIN_PENDENCIES_UPDATED_EVENT } from './pendenciesService';

export type {
  ContractParty,
  CopyrightClause,
  CopyrightContractData,
  CopyrightContractParty,
  CopyrightContractRecord,
  CopyrightContractResponse,
  CopyrightContractStatus,
};

const PREVIEW_CANONICAL_HASH =
  '9d7c1e4a8b32f6041c2e7a89f4b3c01d5e8a9c6b4d3f2a1e0c7b8a9d6e5f4a31';

// PNG 1x1 válido usado apenas no estado preview DEV (`?previewContractState=...`)
const PREVIEW_SIGNATURE_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGQAAAAeCAYAAADf5/9YAAAAWElEQVR4nO3SwQ3AIAwDwU3Zf2VWYQKk/KQi8Z7kE2oDAAAAAIDz1jY73L0n5j475j475j475j475j475j475j475j475j475j475j475j475j47/l8H6w4B02xR6S0AAAAASUVORK5CYII=';

let previewCopyrightContractStore: CopyrightContractRecord | null = null;
let previewInitSignatureKey: string | null = null;

function readPreviewContractQueryParams(): {
  readonly state: CopyrightContractStatus | null;
  readonly party: ContractParty | null;
} {
  if (typeof window === 'undefined') return { state: null, party: null };
  try {
    const params = new URLSearchParams(window.location.search);
    const rawState = params.get('previewContractState');
    const state: CopyrightContractStatus | null =
      rawState === 'pending_signatures' ||
      rawState === 'partially_signed' ||
      rawState === 'fully_signed'
        ? rawState
        : null;
    const rawParty = params.get('previewParty');
    const party: ContractParty | null =
      rawParty === 'owner' || rawParty === 'developer' ? rawParty : null;
    return { state, party };
  } catch {
    return { state: null, party: null };
  }
}

function ensurePreviewCopyrightContract(
  partyHint: ContractParty = 'owner',
): CopyrightContractRecord {
  const query = readPreviewContractQueryParams();
  const effectiveParty: ContractParty = query.party ?? partyHint;
  const initKey = `${query.state ?? 'default'}:${effectiveParty}`;

  if (!previewCopyrightContractStore || previewInitSignatureKey !== initKey) {
    previewInitSignatureKey = initKey;
    const nowIso = '2026-12-26T18:10:00.000Z';
    const ownerSigned =
      query.state === 'partially_signed'
        ? effectiveParty === 'developer'
          ? '2026-12-26T17:45:00.000Z'
          : null
        : query.state === 'fully_signed'
          ? '2026-12-26T17:45:00.000Z'
          : null;
    const developerSigned =
      query.state === 'fully_signed' ? '2026-12-26T18:05:00.000Z' : null;
    const bothSigned = Boolean(ownerSigned && developerSigned);
    const status: CopyrightContractStatus = bothSigned
      ? 'fully_signed'
      : ownerSigned || developerSigned
        ? 'partially_signed'
        : 'pending_signatures';
    const viewerAlreadySigned =
      effectiveParty === 'owner'
        ? ownerSigned !== null
        : developerSigned !== null;
    const otherPartySigned =
      effectiveParty === 'owner'
        ? developerSigned !== null
        : ownerSigned !== null;

    previewCopyrightContractStore = {
      contractId: 'preview-copyright-contract-0001',
      contractCode: COPYRIGHT_CONTRACT_CODE,
      contractVersion: 1,
      contractTitle: COPYRIGHT_CONTRACT_TITLE,
      clauses: COPYRIGHT_CONTRACT_CLAUSES,
      canonicalTextHashSha256: PREVIEW_CANONICAL_HASH,
      status,
      authorized: true,
      party: effectiveParty,
      viewerParty: effectiveParty,
      ownerUserId: COPYRIGHT_CONTRACT_OWNER_USER_ID,
      developerUserId: COPYRIGHT_CONTRACT_DEVELOPER_USER_ID,
      ownerFullName: COPYRIGHT_CONTRACT_OWNER_NAME,
      ownerCpf: COPYRIGHT_CONTRACT_OWNER_CPF,
      ownerAddress: COPYRIGHT_CONTRACT_OWNER_ADDRESS,
      ownerProtectedEmail: COPYRIGHT_CONTRACT_OWNER_PROTECTED_EMAIL,
      developerFullName: COPYRIGHT_CONTRACT_DEVELOPER_NAME,
      developerCpf: COPYRIGHT_CONTRACT_DEVELOPER_CPF,
      developerMaritalStatus: COPYRIGHT_CONTRACT_DEVELOPER_MARITAL_STATUS,
      developerAddress: COPYRIGHT_CONTRACT_DEVELOPER_ADDRESS,
      amountBrl: COPYRIGHT_CONTRACT_AMOUNT_BRL,
      paymentTerms: COPYRIGHT_CONTRACT_PAYMENT_TERMS,
      contractDate: COPYRIGHT_CONTRACT_DATE_ISO,
      forumCity: COPYRIGHT_CONTRACT_FORUM_CITY,
      supportMonths: COPYRIGHT_CONTRACT_SUPPORT_MONTHS,
      supportStartsOn: COPYRIGHT_CONTRACT_SUPPORT_STARTS_ON,
      supportEndsOn: COPYRIGHT_CONTRACT_SUPPORT_ENDS_ON,
      ownerSignedAt: ownerSigned,
      developerSignedAt: developerSigned,
      ownerSignatureDataUrl: ownerSigned ? PREVIEW_SIGNATURE_PNG : null,
      developerSignatureDataUrl: developerSigned ? PREVIEW_SIGNATURE_PNG : null,
      ownerSignatureName: ownerSigned ? COPYRIGHT_CONTRACT_OWNER_NAME : null,
      ownerSignatureCpf: ownerSigned ? COPYRIGHT_CONTRACT_OWNER_CPF : null,
      ownerSignatureIp: ownerSigned ? '177.200.14.82' : null,
      ownerSignatureUserAgent: ownerSigned ? 'MQ-App Browser' : null,
      ownerSignatureHashSha256: ownerSigned
        ? 'a14f90c2b7e158d3c94a62e0f8135b4c7d2e901a3b5c7d9e1f2a4b6c8d0e2f4a'
        : null,
      developerSignatureName: developerSigned
        ? COPYRIGHT_CONTRACT_DEVELOPER_NAME
        : null,
      developerSignatureCpf: developerSigned
        ? COPYRIGHT_CONTRACT_DEVELOPER_CPF
        : null,
      developerSignatureIp: developerSigned ? '177.200.14.95' : null,
      developerSignatureUserAgent: developerSigned ? 'MQ-App Browser' : null,
      developerSignatureHashSha256: developerSigned
        ? 'f72e41b9c8a063d5e12b74c9a3085f6d1e4a8b2c9d0f3a5b7c1e2d4f6a8b0c2e'
        : null,
      fullySignedAt: bothSigned ? '2026-12-26T18:05:00.000Z' : null,
      finalDocumentHashSha256: bothSigned
        ? '5c8e2a1f9b4d7036e2a5c8f1b4d7e0a3c6f9b2d5e8a1c4f7b0d3e6a9c2f5b8d1'
        : null,
      ownerPendencySnoozedUntil: null,
      developerPendencySnoozedUntil: null,
      viewerAlreadySigned,
      otherPartySigned,
      viewerPending: !viewerAlreadySigned,
      canSignNow: status !== 'fully_signed' && !viewerAlreadySigned,
      ownerNeedsSignatureCompletion: false,
      developerNeedsSignatureCompletion: false,
      canDownloadPdf: bothSigned,
      bothSigned,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  }

  const current = previewCopyrightContractStore;
  const viewerAlreadySigned =
    effectiveParty === 'owner'
      ? current.ownerSignedAt !== null
      : current.developerSignedAt !== null;
  const otherPartySigned =
    effectiveParty === 'owner'
      ? current.developerSignedAt !== null
      : current.ownerSignedAt !== null;
  const bothSigned = Boolean(current.ownerSignedAt && current.developerSignedAt);
  const status: CopyrightContractStatus = bothSigned
    ? 'fully_signed'
    : current.ownerSignedAt || current.developerSignedAt
      ? 'partially_signed'
      : 'pending_signatures';

  return {
    ...current,
    status,
    party: effectiveParty,
    viewerParty: effectiveParty,
    viewerAlreadySigned,
    otherPartySigned,
    viewerPending: !viewerAlreadySigned,
    canSignNow: status !== 'fully_signed' && !viewerAlreadySigned,
    canDownloadPdf: bothSigned,
    bothSigned,
  };
}

export function resetPreviewCopyrightContractForTests(): void {
  previewCopyrightContractStore = null;
  previewInitSignatureKey = null;
}

export function isPreviewCopyrightContractPending(
  party: ContractParty = 'owner',
): boolean {
  return ensurePreviewCopyrightContract(party).viewerPending;
}

export function peekCachedCopyrightContract(): CopyrightContractRecord | null {
  const entry = getSmartCacheEntry<CopyrightContractRecord>('copyright_contract');
  return entry?.data ?? null;
}

/**
 * Invalida imediatamente todas as chaves de cache ligadas ao Contrato de Direitos Autorais
 * e às Pendências do Administrador no escopo isolado do usuário atual.
 */
export function invalidateCopyrightContractAndPendenciesCache(detail?: {
  readonly contractId?: string;
  readonly contractCode?: string;
  readonly party?: ContractParty;
}): void {
  invalidateQueryCache('pendencies:');
  invalidateSmartCache([...COPYRIGHT_CONTRACT_CACHE_INVALIDATION_KEYS], {
    backgroundRefresh: true,
  });

  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent(COPYRIGHT_CONTRACT_SIGNED_EVENT, { detail }),
    );
    window.dispatchEvent(new CustomEvent(ADMIN_PENDENCIES_UPDATED_EVENT));
    window.dispatchEvent(new CustomEvent('mq:refresh-pendencies'));
  }
}

/**
 * Dispara navegação direta para Configurações > Direitos Autorais.
 * Quando `autoOpenSignModal === true`, abre automaticamente o fluxo de assinatura
 * assim que o contrato carregar.
 */
export function openCopyrightContractNavigation(options: {
  readonly autoOpenSignModal?: boolean;
} = {}): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent(OPEN_COPYRIGHT_CONTRACT_EVENT, {
      detail: {
        autoOpenSignModal: Boolean(options.autoOpenSignModal),
      },
    }),
  );
}

/**
 * Busca o estado oficial completo do Contrato de Direitos Autorais via
 * `POST /api/admin/copyright` (`action: 'copyright_contract_get'`) usando `apiFetch`
 * com Bearer Token da sessão, com fallback transparente para
 * `client.rpc('admin_get_copyright_contract')`.
 * Somente Mariane (owner) e Weslei (developer ativo) têm acesso.
 */
export async function getCopyrightContract(
  partyHint: ContractParty = 'owner',
): Promise<CopyrightContractRecord> {
  const client = getSupabaseClient() ?? (await bootstrapSupabaseClient());
  if (!client) {
    if (import.meta.env.DEV) {
      const preview = ensurePreviewCopyrightContract(partyHint);
      setSmartCache('copyright_contract', preview, {
        realtimeTables: ['copyright_contracts'],
      });
      return preview;
    }
    throw new Error('Sessão indisponível para carregar o contrato.');
  }

  const { data: sessionData } = await client.auth.getSession();
  const accessToken = sessionData.session?.access_token;

  if (accessToken) {
    try {
      const response = await apiFetch('/api/admin/copyright', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          action: 'copyright_contract_get',
        }),
      });

      if (response.status === 401 || response.status === 403) {
        const deniedBody = (await response
          .json()
          .catch(() => null)) as Record<string, unknown> | null;
        const message =
          deniedBody && typeof deniedBody.error === 'string'
            ? deniedBody.error
            : 'Acesso restrito às partes signatárias deste contrato.';
        throw new Error(message);
      }

      if (response.ok) {
        const payload = (await response
          .json()
          .catch(() => null)) as Record<string, unknown> | null;
        if (payload && typeof payload === 'object') {
          const normalized = normalizeCopyrightContractPayload(
            payload,
            partyHint,
          );
          setSmartCache('copyright_contract', normalized, {
            realtimeTables: ['copyright_contracts'],
          });
          return normalized;
        }
      }
    } catch (err) {
      // Se o servidor recusou explicitamente por permissão, propaga imediatamente sem contornar
      if (
        err instanceof Error &&
        /restrito|autorizado|permiss[aã]o|expirada/i.test(err.message)
      ) {
        throw err;
      }
      // Caso a rota serverless não esteja disponível no ambiente local, usa fallback RPC
    }
  }

  const { data, error } = await client.rpc('admin_get_copyright_contract');
  if (error || !data || typeof data !== 'object') {
    throw new Error(
      error?.message ||
        'Não foi possível carregar o Contrato de Direitos Autorais.',
    );
  }

  const normalized = normalizeCopyrightContractPayload(
    data as Record<string, unknown>,
    partyHint,
  );
  setSmartCache('copyright_contract', normalized, {
    realtimeTables: ['copyright_contracts'],
  });
  return normalized;
}

/** Alias mantido para compatibilidade com importações anteriores. */
export const fetchCopyrightContract = getCopyrightContract;

export interface SignCopyrightContractParams {
  readonly contractCode?: string;
  readonly signatureDataUrl?: string | null;
  readonly signature_data_url?: string | null;
  readonly accepted_terms?: boolean;
  readonly partyHint?: ContractParty;
}

export interface SignCopyrightContractResult {
  readonly signedJustNow: boolean;
  readonly contract: CopyrightContractRecord;
}

/**
 * Registra a assinatura eletrônica definitiva da parte logada (Mariane ou Weslei)
 * via handler `/api/admin/copyright` (`apiFetch` + Bearer Token + IP e navegador capturados no servidor)
 * e limpa imediatamente todos os caches de pendências e boot do usuário autenticado.
 */
export async function signCopyrightContract(
  params: SignCopyrightContractParams,
): Promise<SignCopyrightContractResult> {
  const code = params.contractCode?.trim() || COPYRIGHT_CONTRACT_CODE;
  const partyHint = params.partyHint ?? 'owner';
  const signatureDataUrl =
    params.signature_data_url ?? params.signatureDataUrl ?? null;
  const acceptedTerms = params.accepted_terms ?? true;

  if (!acceptedTerms) {
    throw new Error(
      'É necessário declarar ciência e aceitar os termos do contrato para assinar.',
    );
  }

  const client = getSupabaseClient() ?? (await bootstrapSupabaseClient());

  if (!client) {
    if (import.meta.env.DEV) {
      const current = ensurePreviewCopyrightContract(partyHint);
      const nowIso = new Date().toISOString();
      const willBothBeSigned =
        partyHint === 'owner'
          ? Boolean(current.developerSignedAt)
          : Boolean(current.ownerSignedAt);
      const nextStatus: CopyrightContractStatus = willBothBeSigned
        ? 'fully_signed'
        : 'partially_signed';

      const updated: CopyrightContractRecord =
        partyHint === 'owner'
          ? {
              ...current,
              status: nextStatus,
              ownerSignedAt: current.ownerSignedAt ?? nowIso,
              ownerSignatureDataUrl:
                signatureDataUrl ?? current.ownerSignatureDataUrl,
              ownerSignatureName: current.ownerFullName,
              ownerSignatureCpf: current.ownerCpf,
              ownerSignatureIp: current.ownerSignatureIp ?? '177.200.14.82',
              ownerSignatureHashSha256:
                current.ownerSignatureHashSha256 ??
                'a14f90c2b7e158d3c94a62e0f8135b4c7d2e901a3b5c7d9e1f2a4b6c8d0e2f4a',
              ownerPendencySnoozedUntil: null,
              fullySignedAt: current.fullySignedAt ?? (willBothBeSigned ? nowIso : null),
              finalDocumentHashSha256: willBothBeSigned
                ? '5c8e2a1f9b4d7036e2a5c8f1b4d7e0a3c6f9b2d5e8a1c4f7b0d3e6a9c2f5b8d1'
                : null,
              viewerAlreadySigned: true,
              viewerPending: false,
              canSignNow: false,
              ownerNeedsSignatureCompletion: false,
              canDownloadPdf: willBothBeSigned,
              bothSigned: willBothBeSigned,
              updatedAt: nowIso,
            }
          : {
              ...current,
              status: nextStatus,
              developerSignedAt: current.developerSignedAt ?? nowIso,
              developerSignatureDataUrl:
                signatureDataUrl ?? current.developerSignatureDataUrl,
              developerSignatureName: current.developerFullName,
              developerSignatureCpf: current.developerCpf,
              developerSignatureIp:
                current.developerSignatureIp ?? '177.200.14.95',
              developerSignatureHashSha256:
                current.developerSignatureHashSha256 ??
                'f72e41b9c8a063d5e12b74c9a3085f6d1e4a8b2c9d0f3a5b7c1e2d4f6a8b0c2e',
              developerPendencySnoozedUntil: null,
              fullySignedAt: current.fullySignedAt ?? (willBothBeSigned ? nowIso : null),
              finalDocumentHashSha256: willBothBeSigned
                ? '5c8e2a1f9b4d7036e2a5c8f1b4d7e0a3c6f9b2d5e8a1c4f7b0d3e6a9c2f5b8d1'
                : null,
              viewerAlreadySigned: true,
              viewerPending: false,
              canSignNow: false,
              developerNeedsSignatureCompletion: false,
              canDownloadPdf: willBothBeSigned,
              bothSigned: willBothBeSigned,
              updatedAt: nowIso,
            };

      previewCopyrightContractStore = updated;
      setSmartCache('copyright_contract', updated, {
        realtimeTables: ['copyright_contracts'],
      });
      invalidateCopyrightContractAndPendenciesCache({
        contractId: updated.contractId,
        contractCode: updated.contractCode,
        party: updated.party,
      });
      return {
        signedJustNow: true,
        contract: updated,
      };
    }
    throw new Error('Sessão indisponível para registrar a assinatura.');
  }

  // Assinatura via handler Vercel usando apiFetch: o servidor captura o IP real e o
  // navegador e executa a RPC com o JWT da sessão (auth.uid exato da parte).
  const { data: sessionData } = await client.auth.getSession();
  const accessToken = sessionData.session?.access_token;
  if (!accessToken) {
    throw new Error('Sessão expirada. Entre novamente para assinar o contrato.');
  }

  const response = await apiFetch('/api/admin/copyright', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({
      action: 'copyright_contract_sign',
      contract_code: code,
      signature_data_url: signatureDataUrl,
      accepted_terms: true,
    }),
  });

  const data = (await response
    .json()
    .catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || !data || typeof data !== 'object') {
    const handlerMessage =
      data && typeof data.error === 'string' ? data.error : null;
    throw new Error(
      handlerMessage || 'Não foi possível registrar sua assinatura no contrato.',
    );
  }

  const raw = data;
  const signedJustNow = Boolean(raw.signed ?? raw.signed_just_now ?? raw.ok);
  const previous = peekCachedCopyrightContract();
  const mergedRaw: Record<string, unknown> = {
    ...(previous
      ? {
          contract_id: previous.contractId,
          contract_code: previous.contractCode,
          contract_title: previous.contractTitle,
          contract_clauses: previous.clauses,
          canonical_text_hash_sha256: previous.canonicalTextHashSha256,
          owner_user_id: previous.ownerUserId,
          developer_user_id: previous.developerUserId,
          owner_full_name: previous.ownerFullName,
          owner_cpf: previous.ownerCpf,
          owner_address: previous.ownerAddress,
          owner_protected_email: previous.ownerProtectedEmail,
          developer_full_name: previous.developerFullName,
          developer_cpf: previous.developerCpf,
          developer_marital_status: previous.developerMaritalStatus,
          developer_address: previous.developerAddress,
          amount_brl: previous.amountBrl,
          payment_terms: previous.paymentTerms,
          contract_date: previous.contractDate,
          forum_city: previous.forumCity,
          support_months: previous.supportMonths,
          support_starts_on: previous.supportStartsOn,
          support_ends_on: previous.supportEndsOn,
          owner_signed_at: previous.ownerSignedAt,
          developer_signed_at: previous.developerSignedAt,
          owner_signature_data_url: previous.ownerSignatureDataUrl,
          developer_signature_data_url: previous.developerSignatureDataUrl,
          owner_signature_ip: previous.ownerSignatureIp,
          owner_signature_hash_sha256: previous.ownerSignatureHashSha256,
          developer_signature_ip: previous.developerSignatureIp,
          developer_signature_hash_sha256: previous.developerSignatureHashSha256,
          created_at: previous.createdAt,
        }
      : {}),
    ...raw,
    viewer_already_signed: true,
    viewer_pending: false,
    can_sign_now: false,
    ...(partyHint === 'owner'
      ? {
          owner_needs_signature_completion: false,
          ...(signatureDataUrl
            ? { owner_signature_data_url: signatureDataUrl }
            : {}),
        }
      : {}),
    ...(partyHint === 'developer'
      ? {
          developer_needs_signature_completion: false,
          ...(signatureDataUrl
            ? { developer_signature_data_url: signatureDataUrl }
            : {}),
        }
      : {}),
  };

  let normalized = normalizeCopyrightContractPayload(mergedRaw, partyHint);
  setSmartCache('copyright_contract', normalized, {
    realtimeTables: ['copyright_contracts'],
  });

  // Recarrega o registro completo selado (hashes SHA-256 finais, IP real e ambas as assinaturas)
  try {
    normalized = await getCopyrightContract(partyHint);
  } catch {
    // Mantém o objeto normalizado recém-salvo se o refresh falhar por rede intermitente
  }

  if (signedJustNow) {
    invalidateCopyrightContractAndPendenciesCache({
      contractId: normalized.contractId,
      contractCode: normalized.contractCode,
      party: normalized.party,
    });
  }

  return {
    signedJustNow,
    contract: normalized,
  };
}
