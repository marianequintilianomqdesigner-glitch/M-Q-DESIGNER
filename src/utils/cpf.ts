/**
 * Utilitário oficial e centralizado de limpeza, formatação e validação de CPF
 * seguindo exatamente a fórmula oficial da Receita Federal (Módulo 11).
 * Fonte única de verdade para Frontend, Backend (/api/* e /serverless/*) e testes.
 */

/**
 * Remove todos os caracteres não numéricos de uma string de CPF.
 */
export function cleanCpf(value: string | null | undefined): string {
  return (value || '').replace(/\D/g, '');
}

/**
 * Indica se o valor contém máscara de privacidade (ex.: ***.456.789-**),
 * ou marcador interno de sistema (ex.: PENDENTE-uuid, BAN-uuid),
 * que nunca deve ser tratado como dígitos editáveis de CPF.
 */
export function isMaskedCpfValue(value: string | null | undefined): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (trimmed.includes('*')) return true;
  if (/^(PENDENTE|BAN)-/i.test(trimmed)) return true;
  if (/[A-Za-z]/.test(trimmed)) return true;
  return false;
}

/**
 * Formata até 11 dígitos numéricos no padrão brasileiro 000.000.000-00.
 */
export function formatCpf(value: string | null | undefined): string {
  const digits = cleanCpf(value).slice(0, 11);
  if (digits.length <= 3) return digits;
  if (digits.length <= 6) return `${digits.slice(0, 3)}.${digits.slice(3)}`;
  if (digits.length <= 9) {
    return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6)}`;
  }
  return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9)}`;
}

/**
 * Valida CPF com a fórmula oficial da Receita Federal (aceita com ou sem pontuação).
 */
export function isValidCpf(value: string | null | undefined): boolean {
  const clean = cleanCpf(value);
  if (clean.length !== 11) return false;
  if (/^(\d)\1{10}$/.test(clean)) return false;

  // 1º dígito verificador
  let sum = 0;
  for (let i = 0; i < 9; i += 1) {
    sum += Number(clean[i]) * (10 - i);
  }
  let rem = sum % 11;
  const dv1 = rem < 2 ? 0 : 11 - rem;
  if (dv1 !== Number(clean[9])) return false;

  // 2º dígito verificador
  sum = 0;
  for (let i = 0; i < 10; i += 1) {
    sum += Number(clean[i]) * (11 - i);
  }
  rem = sum % 11;
  const dv2 = rem < 2 ? 0 : 11 - rem;
  if (dv2 !== Number(clean[10])) return false;

  return true;
}

/**
 * Extrai um CPF inicial limpo e formatado para preencher inputs editáveis,
 * ignorando máscaras de privacidade ("***") e marcadores internos ("PENDENTE-", "BAN-")
 * para nunca corromper a edição com dígitos falsos.
 */
export function normalizeEditableCpfInput(
  value: string | null | undefined,
): string {
  if (!value || isMaskedCpfValue(value)) {
    return '';
  }
  const clean = cleanCpf(value);
  return clean.length > 0 ? formatCpf(clean) : '';
}

export interface ProfileCpfUpdateResolution {
  readonly ok: boolean;
  readonly error?: string;
  /**
   * Valor exato para enviar em p_cpf na RPC update_my_account_identity:
   * - null: não alterar CPF no banco (permite editar nome/telefone sem travar em CPF inalterado/legado)
   * - '': limpar CPF (permitido para owner/admin)
   * - 11 dígitos numéricos: atualizar para novo CPF válido
   */
  readonly rpcCpf: string | null;
  readonly cpfChanged: boolean;
  readonly displayCpf: string;
}

/**
 * Resolve de forma determinística a validação e o payload p_cpf ao editar dados cadastrais
 * de Administrador ou Cliente, alinhado à RPC public.update_my_account_identity:
 * - Se o CPF não foi alterado em relação ao valor inicial, nunca bloqueia a edição de outros campos.
 * - Se Administrador limpar o CPF, envia '' para permitir remoção.
 * - Se um novo CPF foi informado, valida pela fórmula oficial da Receita Federal e envia 11 dígitos limpos.
 */
export function resolveProfileCpfUpdate(params: {
  readonly inputCpf: string;
  readonly initialCpfDigits: string;
  readonly storedCpf?: string | null;
  readonly isStaff: boolean;
}): ProfileCpfUpdateResolution {
  const inputDigits = cleanCpf(params.inputCpf);
  const initialDigits = cleanCpf(params.initialCpfDigits);
  const storedDisplay = normalizeEditableCpfInput(params.storedCpf);

  // CPF não foi alterado pelo usuário: não valida nem sobrescreve no banco
  if (inputDigits === initialDigits) {
    return {
      ok: true,
      rpcCpf: null,
      cpfChanged: false,
      displayCpf: storedDisplay,
    };
  }

  // Usuário limpou o campo de CPF
  if (inputDigits.length === 0) {
    if (params.isStaff) {
      return {
        ok: true,
        rpcCpf: '',
        cpfChanged: true,
        displayCpf: '',
      };
    }
    // Cliente deixou vazio ao editar outros campos: preserva o CPF atual no banco
    return {
      ok: true,
      rpcCpf: null,
      cpfChanged: false,
      displayCpf: storedDisplay,
    };
  }

  // Novo CPF informado: valida obrigatoriamente com a fórmula oficial da Receita Federal
  if (!isValidCpf(inputDigits)) {
    return {
      ok: false,
      error:
        'CPF inválido. Verifique os 11 dígitos e os dígitos verificadores.',
      rpcCpf: null,
      cpfChanged: true,
      displayCpf: storedDisplay,
    };
  }

  return {
    ok: true,
    rpcCpf: inputDigits,
    cpfChanged: true,
    displayCpf: formatCpf(inputDigits),
  };
}
