export const MQ_PUSH_DEVICE_VERIFIED_STORAGE_KEY = 'mq_push_device_verified_v1';

export type SyncPushGateStatus =
  | 'checking'
  | 'ready'
  | 'prompt'
  | 'needs_subscription'
  | 'denied'
  | 'ios_safari_required'
  | 'unsupported';

export interface PushDeviceCacheRecord {
  readonly verified: true;
  readonly verifiedAt: number;
  readonly endpointHint?: string | null;
}

export interface PushEnvironmentSnapshot {
  readonly isIosBrowser: boolean;
  readonly hasNotificationApi: boolean;
  readonly hasServiceWorker: boolean;
  readonly hasPushManager: boolean;
  readonly permission: NotificationPermission | 'unsupported';
  readonly deviceCache: PushDeviceCacheRecord | null;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function readPushDeviceCache(
  storage?: StorageLike | null,
): PushDeviceCacheRecord | null {
  const target =
    storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
  if (!target) return null;
  try {
    const raw = target.getItem(MQ_PUSH_DEVICE_VERIFIED_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PushDeviceCacheRecord> | null;
    if (
      parsed &&
      parsed.verified === true &&
      typeof parsed.verifiedAt === 'number' &&
      Number.isFinite(parsed.verifiedAt)
    ) {
      return {
        verified: true,
        verifiedAt: parsed.verifiedAt,
        endpointHint:
          typeof parsed.endpointHint === 'string' ? parsed.endpointHint : null,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function markPushDeviceVerified(
  endpoint?: string | null,
  storage?: StorageLike | null,
): PushDeviceCacheRecord {
  const record: PushDeviceCacheRecord = {
    verified: true,
    verifiedAt: Date.now(),
    endpointHint: endpoint ? endpoint.slice(-24) : null,
  };
  const target =
    storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
  if (target) {
    try {
      target.setItem(
        MQ_PUSH_DEVICE_VERIFIED_STORAGE_KEY,
        JSON.stringify(record),
      );
    } catch {
      // Armazenamento indisponível (modo privado restrito) — segue em memória
    }
  }
  return record;
}

export function clearPushDeviceVerified(storage?: StorageLike | null): void {
  const target =
    storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
  if (!target) return;
  try {
    target.removeItem(MQ_PUSH_DEVICE_VERIFIED_STORAGE_KEY);
  } catch {
    // Silencioso
  }
}

/**
 * Resolve sincronamente o estado inicial do Push PWA no dispositivo:
 * - Se o aparelho já validou Push anteriormente e o navegador mantém permissão `'granted'`,
 *   retorna `'ready'` imediatamente sem exibir "Verificando..." nem revalidar toda hora.
 * - Se a permissão está `'default'` ou `'denied'`, retorna imediatamente sem spinner artificial.
 * - Só entra em `'checking'` quando o navegador já concedeu `'granted'` mas ainda falta
 *   concluir o registro inicial único deste dispositivo.
 */
export function resolveSyncPushGateStatus(
  env: PushEnvironmentSnapshot,
): SyncPushGateStatus {
  if (env.isIosBrowser) {
    return 'ios_safari_required';
  }
  if (!env.hasNotificationApi || !env.hasServiceWorker || !env.hasPushManager) {
    return 'unsupported';
  }
  if (env.permission === 'denied') {
    return 'denied';
  }
  if (env.permission === 'default') {
    return 'prompt';
  }
  if (env.permission === 'granted' && env.deviceCache?.verified) {
    return 'ready';
  }
  return 'checking';
}

export type ClientAccessGateState =
  | 'checking'
  | 'verified'
  | 'needs_push'
  | 'needs_code'
  | 'verification_error';

export interface InitialClientGateInput {
  readonly isStaff: boolean;
  readonly hasSupabaseClient: boolean;
  readonly isDevPreviewGate: boolean;
  readonly initialAccessCodeVerified?: boolean;
}

/**
 * Máquina de estados fail-closed para a trava de 1º login / código de 6 dígitos da cliente:
 * - Equipe administrativa (`owner` / `admin`) entra direto (2FA administrativo próprio).
 * - Quando o perfil já trouxe `access_code_verified = true` do banco, entra imediatamente (zero tela preta).
 * - Quando `access_code_verified = false` ou indefinido, entra em `'checking'` para validar
 *   `device_push_registered` e `can_proceed_to_code_confirmation` no banco antes de abrir `/confirmar-acesso`.
 * - NUNCA libera por timeout ou erro.
 */
export function resolveInitialClientGateState(
  input: InitialClientGateInput,
): ClientAccessGateState {
  if (input.isStaff) return 'verified';
  if (!input.hasSupabaseClient) {
    return input.isDevPreviewGate ? 'needs_code' : 'verified';
  }
  if (input.initialAccessCodeVerified === true) {
    return 'verified';
  }
  return 'checking';
}

export interface RpcAccessStatusInput {
  readonly error: boolean;
  readonly role?: string | null;
  readonly accessCodeVerified?: boolean | null;
  readonly devicePushRegistered?: boolean | null;
  readonly canProceedToCodeConfirmation?: boolean | null;
  /** Permite avançar para o OTP por Gmail somente em dispositivo sem Push. */
  readonly gmailFallback?: boolean;
}

/**
 * Resolve o resultado da RPC `get_my_access_verification_status` em modo estritamente fail-closed:
 * - Erros de rede ou respostas inválidas NUNCA liberam o dashboard (`'verification_error'`).
 * - Para cliente com 1º acesso pendente, avança para `'needs_code'` quando
 *   `devicePushRegistered === true` E `canProceedToCodeConfirmation === true`.
 * - O sinal `gmailFallback` permite o mesmo avanço somente quando o navegador
 *   não oferece Push ou está no Safari iOS; erros e verificação continuam obrigatórios.
 * - Caso contrário, bloqueia na tela obrigatória `'needs_push'` sem navegar para `/confirmar-acesso`.
 */
export function resolveClientGateAfterRpc(
  input: RpcAccessStatusInput,
): ClientAccessGateState {
  if (input.error) {
    return 'verification_error';
  }
  if (input.role === 'owner' || input.role === 'admin') {
    return 'verified';
  }
  if (input.accessCodeVerified === true) {
    return 'verified';
  }
  if (input.gmailFallback === true) {
    return 'needs_code';
  }
  if (
    input.devicePushRegistered === true &&
    input.canProceedToCodeConfirmation === true
  ) {
    return 'needs_code';
  }
  return 'needs_push';
}
