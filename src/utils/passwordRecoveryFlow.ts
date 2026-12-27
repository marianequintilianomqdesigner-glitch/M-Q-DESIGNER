/**
 * Máquina de estados pura e validadores para o fluxo obrigatório em 2 etapas
 * de redefinição de senha (`/auth/redefinir-senha`) para Cliente e Administrador:
 *
 *   Link do Gmail -> Passo 1 de 2 (Perguntas de Segurança verificadas no servidor)
 *   -> Confirmação -> Passo 2 de 2 (Criar Nova Senha) -> Conclusão + Limpeza de Sessão.
 *
 * O `resetAuthorizationToken` permanece estritamente em memória (nunca gravado
 * em localStorage ou sessionStorage).
 */

import type { UserRole } from '../types/database.ts';
import {
  isAuthCallbackPathname,
  parseAuthCallbackFromLocation,
} from './authCallback.ts';
import {
  validateClientPassword,
  validatePasswordStrength,
} from './validators.ts';

export type PasswordRecoveryPhase =
  | 'verifying-link'
  | 'invalid-link'
  | 'locked'
  | 'challenge'
  | 'new-password'
  | 'completed';

export interface PasswordStrengthChecks {
  readonly minLength: boolean;
  readonly hasUpper: boolean;
  readonly hasLower: boolean;
  readonly hasNumber: boolean;
  readonly hasSpecial: boolean;
}

export interface PasswordStrengthEvaluation {
  readonly score: 0 | 1 | 2 | 3 | 4;
  readonly label: 'Muito curta' | 'Fraca' | 'Média' | 'Boa' | 'Forte';
  readonly barTone: 'muted' | 'red' | 'amber' | 'gold' | 'emerald';
  readonly meetsClientMinimum: boolean;
  readonly meetsAdminPolicy: boolean;
  readonly checks: PasswordStrengthChecks;
}

export interface PasswordRecoveryMachineState {
  readonly phase: PasswordRecoveryPhase;
  readonly accountRole: UserRole;
  readonly attemptsRemaining: number;
  readonly step1Verified: boolean;
  readonly resetAuthorizationToken: string | null;
  readonly errorMessage: string | null;
  readonly completedRedirectPath: string;
}

export function createInitialRecoveryMachineState(
  accountRole: UserRole = 'client',
  attemptsRemaining = 3,
): PasswordRecoveryMachineState {
  return {
    phase: 'verifying-link',
    accountRole,
    attemptsRemaining,
    step1Verified: false,
    resetAuthorizationToken: null,
    errorMessage: null,
    completedRedirectPath: '/',
  };
}

/**
 * Determina se a URL atual deve abrir diretamente a tela de ação por e-mail
 * (incluindo `/auth/redefinir-senha`) sem ser interceptada ou redirecionada
 * pela Vitrine Pública ou pelo BrandBootGate.
 */
export function shouldBypassBootGateForAuthAction(
  pathname: string,
  search: string,
  hash: string,
): boolean {
  if (isAuthCallbackPathname(pathname)) {
    return true;
  }
  return parseAuthCallbackFromLocation(pathname, search, hash) !== null;
}

/**
 * Avalia força visual da senha para exibição tanto para Clientes quanto para
 * Administradores, preservando as regras oficiais de validação de cada perfil.
 */
export function evaluatePasswordStrength(
  password: string,
): PasswordStrengthEvaluation {
  const trimmedLength = password.trim().length;
  const checks: PasswordStrengthChecks = {
    minLength: password.length >= 8 && trimmedLength >= 8,
    hasUpper: /[A-Z]/.test(password),
    hasLower: /[a-z]/.test(password),
    hasNumber: /\d/.test(password),
    hasSpecial: /[^A-Za-z0-9]/.test(password),
  };

  const meetsClientMinimum = validateClientPassword(password).valid;
  const meetsAdminPolicy = validatePasswordStrength(password).valid;

  if (!password) {
    return {
      score: 0,
      label: 'Muito curta',
      barTone: 'muted',
      meetsClientMinimum: false,
      meetsAdminPolicy: false,
      checks,
    };
  }

  if (!checks.minLength) {
    return {
      score: 1,
      label: 'Muito curta',
      barTone: 'red',
      meetsClientMinimum: false,
      meetsAdminPolicy: false,
      checks,
    };
  }

  let complexityPoints = 0;
  if (checks.hasUpper && checks.hasLower) complexityPoints += 1;
  else if (checks.hasUpper || checks.hasLower) complexityPoints += 0.5;
  if (checks.hasNumber) complexityPoints += 1;
  if (checks.hasSpecial) complexityPoints += 1;
  if (password.length >= 12) complexityPoints += 0.5;

  if (complexityPoints >= 3) {
    return {
      score: 4,
      label: 'Forte',
      barTone: 'emerald',
      meetsClientMinimum,
      meetsAdminPolicy,
      checks,
    };
  }

  if (complexityPoints >= 2) {
    return {
      score: 3,
      label: 'Boa',
      barTone: 'gold',
      meetsClientMinimum,
      meetsAdminPolicy,
      checks,
    };
  }

  if (complexityPoints >= 1) {
    return {
      score: 2,
      label: 'Média',
      barTone: 'amber',
      meetsClientMinimum,
      meetsAdminPolicy,
      checks,
    };
  }

  return {
    score: 1,
    label: 'Fraca',
    barTone: 'red',
    meetsClientMinimum,
    meetsAdminPolicy,
    checks,
  };
}

/**
 * Garante que o Passo 2 (Criar Nova Senha) somente pode ser acessado após
 * confirmação real das perguntas de segurança no servidor.
 */
export function canAccessNewPasswordStep(
  state: Pick<
    PasswordRecoveryMachineState,
    'phase' | 'step1Verified' | 'resetAuthorizationToken'
  >,
): boolean {
  return (
    state.phase === 'new-password' &&
    state.step1Verified &&
    Boolean(state.resetAuthorizationToken && state.resetAuthorizationToken.trim())
  );
}

/**
 * Transição pura: link validado no servidor -> exibe Passo 1 (Perguntas de Segurança).
 */
export function transitionOnLinkValidated(
  state: PasswordRecoveryMachineState,
  payload: {
    readonly accountRole: UserRole;
    readonly attemptsRemaining: number;
  },
): PasswordRecoveryMachineState {
  if (payload.attemptsRemaining <= 0) {
    return {
      ...state,
      phase: 'locked',
      accountRole: payload.accountRole,
      attemptsRemaining: 0,
      step1Verified: false,
      resetAuthorizationToken: null,
      errorMessage:
        'Verificação temporariamente bloqueada após 3 tentativas incorretas.',
    };
  }

  return {
    ...state,
    phase: 'challenge',
    accountRole: payload.accountRole,
    attemptsRemaining: payload.attemptsRemaining,
    step1Verified: false,
    resetAuthorizationToken: null,
    errorMessage: null,
  };
}

/**
 * Transição pura: resposta do Passo 1 validada pelo servidor.
 * - Se correta: guarda `resetAuthorizationToken` em memória e libera o Passo 2.
 * - Se incorreta: permanece no Passo 1 com alerta de tentativas restantes (ou bloqueia em 0).
 */
export function transitionOnStep1ServerResult(
  state: PasswordRecoveryMachineState,
  result:
    | {
        readonly ok: true;
        readonly verified: true;
        readonly resetAuthorizationToken: string;
        readonly attemptsRemaining?: number;
      }
    | {
        readonly ok: false;
        readonly locked?: boolean;
        readonly attemptsRemaining?: number;
        readonly error?: string;
      },
): PasswordRecoveryMachineState {
  if (result.ok) {
    const trimmedToken = result.resetAuthorizationToken.trim();
    if (result.verified && trimmedToken) {
      return {
        ...state,
        phase: 'new-password',
        step1Verified: true,
        resetAuthorizationToken: trimmedToken,
        attemptsRemaining: result.attemptsRemaining ?? state.attemptsRemaining,
        errorMessage: null,
      };
    }
    return {
      ...state,
      phase: 'challenge',
      step1Verified: false,
      resetAuthorizationToken: null,
      errorMessage:
        'Não foi possível confirmar a verificação de segurança. Tente novamente.',
    };
  }

  const nextRemaining =
    typeof result.attemptsRemaining === 'number'
      ? Math.max(0, result.attemptsRemaining)
      : Math.max(0, state.attemptsRemaining - 1);

  if (result.locked || nextRemaining === 0) {
    return {
      ...state,
      phase: 'locked',
      step1Verified: false,
      resetAuthorizationToken: null,
      attemptsRemaining: 0,
      errorMessage:
        result.error ??
        'Limite de 3 tentativas incorretas atingido. Solicite um novo link.',
    };
  }

  return {
    ...state,
    phase: 'challenge',
    step1Verified: false,
    resetAuthorizationToken: null,
    attemptsRemaining: nextRemaining,
    errorMessage:
      result.error ??
      'As respostas de segurança não conferem com os dados cadastrados nesta conta.',
  };
}

/**
 * Valida a nova senha e confirmação no Passo 2 antes do envio ao servidor.
 */
export function validateRecoveryNewPasswordStep(params: {
  readonly accountRole: UserRole;
  readonly newPassword: string;
  readonly confirmPassword: string;
}): { readonly valid: boolean; readonly error: string | null } {
  const isAdmin =
    params.accountRole === 'admin' || params.accountRole === 'owner';
  const check = isAdmin
    ? validatePasswordStrength(params.newPassword)
    : validateClientPassword(params.newPassword);

  if (!check.valid) {
    return {
      valid: false,
      error: check.reason ?? 'A nova senha não atende aos requisitos mínimos.',
    };
  }

  if (params.newPassword !== params.confirmPassword) {
    return {
      valid: false,
      error: 'A confirmação de senha não coincide com a nova senha.',
    };
  }

  return { valid: true, error: null };
}

/**
 * Resolve o destino seguro pós-redefinição conforme o perfil da conta:
 * - Cliente -> Login do Cliente (`/#entrar`)
 * - Administrador / Proprietária -> Portal Administrativo (`redirectPath`)
 */
export function resolvePostRecoveryDestination(
  role: UserRole,
  serverRedirectPath?: string | null,
): string {
  if (role === 'admin' || role === 'owner') {
    const cleaned = (serverRedirectPath ?? '').trim();
    if (cleaned.startsWith('/') && cleaned !== '/' && cleaned !== '/#entrar') {
      return cleaned;
    }
    return '/';
  }
  return '/#entrar';
}

/**
 * Transição pura: conclusão no servidor limpa o token de autorização da memória
 * e define o destino correto de login.
 */
export function transitionOnPasswordCompleted(
  state: PasswordRecoveryMachineState,
  payload: {
    readonly role: UserRole;
    readonly redirectPath?: string | null;
  },
): PasswordRecoveryMachineState {
  return {
    ...state,
    phase: 'completed',
    accountRole: payload.role,
    step1Verified: true,
    resetAuthorizationToken: null,
    errorMessage: null,
    completedRedirectPath: resolvePostRecoveryDestination(
      payload.role,
      payload.redirectPath,
    ),
  };
}
