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
 * que nunca deve ser tratada como dígitos editáveis de CPF.
 */
export function isMaskedCpfValue(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.includes('*');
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
 * ignorando máscaras de privacidade ("***") para nunca corromper a edição.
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
