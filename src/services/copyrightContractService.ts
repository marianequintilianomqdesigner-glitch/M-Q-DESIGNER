import { bootstrapSupabaseClient, getSupabaseClient } from '../lib/supabase';
import {
  getSmartCacheEntry,
  invalidateSmartCache,
  setSmartCache,
} from '../store/smartDataCache';
import { invalidateQueryCache } from '../utils/queryCache';
import {
  COPYRIGHT_CONTRACT_CACHE_INVALIDATION_KEYS,
  COPYRIGHT_CONTRACT_CODE,
  COPYRIGHT_CONTRACT_DEVELOPER_USER_ID,
  COPYRIGHT_CONTRACT_OWNER_USER_ID,
  COPYRIGHT_CONTRACT_SIGNED_EVENT,
  normalizeCopyrightContractPayload,
  OPEN_COPYRIGHT_CONTRACT_EVENT,
  type CopyrightContractParty,
  type CopyrightContractRecord,
} from '../utils/copyrightContract';
import { ADMIN_PENDENCIES_UPDATED_EVENT } from './pendenciesService';

let previewCopyrightContractStore: CopyrightContractRecord | null = null;

function ensurePreviewCopyrightContract(
  party: CopyrightContractParty = 'owner',
): CopyrightContractRecord {
  if (!previewCopyrightContractStore) {
    const nowIso = new Date().toISOString();
    previewCopyrightContractStore = {
      contractId: 'preview-copyright-contract-0001',
      contractCode: COPYRIGHT_CONTRACT_CODE,
      party,
      ownerUserId: COPYRIGHT_CONTRACT_OWNER_USER_ID,
      developerUserId: COPYRIGHT_CONTRACT_DEVELOPER_USER_ID,
      ownerFullName: 'Mariane Quintiliano Malaquias da Silva',
      developerFullName: 'Weslei Alves Santos',
      ownerSignedAt: null,
      developerSignedAt: null,
      ownerSignatureDataUrl: null,
      developerSignatureDataUrl: null,
      ownerPendencySnoozedUntil: null,
      developerPendencySnoozedUntil: null,
      viewerPending: true,
      canSignNow: true,
      bothSigned: false,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  }
  const viewerPending =
    party === 'owner'
      ? previewCopyrightContractStore.ownerSignedAt === null
      : previewCopyrightContractStore.developerSignedAt === null;
  return {
    ...previewCopyrightContractStore,
    party,
    viewerPending,
    canSignNow: viewerPending,
    bothSigned: Boolean(
      previewCopyrightContractStore.ownerSignedAt &&
        previewCopyrightContractStore.developerSignedAt,
    ),
  };
}

export function resetPreviewCopyrightContractForTests(): void {
  previewCopyrightContractStore = null;
}

export function isPreviewCopyrightContractPending(
  party: CopyrightContractParty = 'owner',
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
  readonly party?: CopyrightContractParty;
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
 * Busca o estado oficial do Contrato de Direitos Autorais via `admin_get_copyright_contract()`.
 * Somente Mariane (owner) e Weslei (developer ativo) têm acesso.
 */
export async function fetchCopyrightContract(
  partyHint: CopyrightContractParty = 'owner',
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

export interface SignCopyrightContractResult {
  readonly signedJustNow: boolean;
  readonly contract: CopyrightContractRecord;
}

/**
 * Registra a assinatura eletrônica definitiva da parte logada (Mariane ou Weslei)
 * via handler `/api/admin/copyright` (IP real capturado no servidor) e limpa imediatamente
 * todos os caches de pendências e boot do usuário autenticado.
 */
export async function signCopyrightContract(params: {
  readonly contractCode?: string;
  readonly signatureDataUrl?: string | null;
  readonly partyHint?: CopyrightContractParty;
}): Promise<SignCopyrightContractResult> {
  const code = params.contractCode?.trim() || COPYRIGHT_CONTRACT_CODE;
  const partyHint = params.partyHint ?? 'owner';
  const client = getSupabaseClient() ?? (await bootstrapSupabaseClient());

  if (!client) {
    if (import.meta.env.DEV) {
      const current = ensurePreviewCopyrightContract(partyHint);
      const nowIso = new Date().toISOString();
      const updated: CopyrightContractRecord =
        partyHint === 'owner'
          ? {
              ...current,
              ownerSignedAt: current.ownerSignedAt ?? nowIso,
              ownerSignatureDataUrl:
                params.signatureDataUrl ?? current.ownerSignatureDataUrl,
              ownerPendencySnoozedUntil: null,
              viewerPending: false,
              canSignNow: false,
              bothSigned: Boolean(current.developerSignedAt),
              updatedAt: nowIso,
            }
          : {
              ...current,
              developerSignedAt: current.developerSignedAt ?? nowIso,
              developerSignatureDataUrl:
                params.signatureDataUrl ?? current.developerSignatureDataUrl,
              developerPendencySnoozedUntil: null,
              viewerPending: false,
              canSignNow: false,
              bothSigned: Boolean(current.ownerSignedAt),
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

  // Assinatura via handler Vercel: o servidor captura o IP real e o
  // navegador e executa a RPC com o JWT da sessão (auth.uid exato da parte).
  const { data: sessionData } = await client.auth.getSession();
  const accessToken = sessionData.session?.access_token;
  if (!accessToken) {
    throw new Error('Sessão expirada. Entre novamente para assinar o contrato.');
  }

  const response = await fetch('/api/admin/copyright', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'MQ-App',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({
      action: 'copyright_contract_sign',
      contract_code: code,
      signature_data_url: params.signatureDataUrl ?? null,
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
          owner_user_id: previous.ownerUserId,
          developer_user_id: previous.developerUserId,
          owner_full_name: previous.ownerFullName,
          developer_full_name: previous.developerFullName,
          owner_signature_data_url: previous.ownerSignatureDataUrl,
          developer_signature_data_url: previous.developerSignatureDataUrl,
          created_at: previous.createdAt,
        }
      : {}),
    ...raw,
    viewer_pending: false,
    ...(partyHint === 'owner' && params.signatureDataUrl
      ? { owner_signature_data_url: params.signatureDataUrl }
      : {}),
    ...(partyHint === 'developer' && params.signatureDataUrl
      ? { developer_signature_data_url: params.signatureDataUrl }
      : {}),
  };

  const normalized = normalizeCopyrightContractPayload(mergedRaw, partyHint);
  setSmartCache('copyright_contract', normalized, {
    realtimeTables: ['copyright_contracts'],
  });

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
