/**
 * Utilitário oficial e centralizado de CPF (Receita Federal).
 * Fonte única de verdade para limpeza, formatação, sanitização e validação
 * com os 2 dígitos verificadores oficiais em todo o Frontend e Backend.
 */

const PLACEHOLDER_CPF_PATTERN =
  /(\*|PENDENTE|BAN|DEL|REMOV|OWNER|ADMIN|TEMP|NULL)/i;

/**
 * Remove qualquer caractere não numérico e limita a 11 dígitos.
 */
export function cleanCpf(value: string | null | undefined): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\D/g, '').slice(0, 11);
}

/**
 * Aplica máscara oficial brasileira de CPF: 000.000.000-00.
 */
export function formatCpf(value: string | null | undefined): string {
  const digits = cleanCpf(value);
  if (digits.length <= 3) return digits;
  if (digits.length <= 6) return `${digits.slice(0, 3)}.${digits.slice(3)}`;
  if (digits.length <= 9) {
    return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6)}`;
  }
  return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9)}`;
}

/**
 * Valida CPF com o algoritmo oficial da Receita Federal:
 * - Limpa qualquer máscara antes de validar (nunca rejeita por causa de pontuação).
 * - Exige exatamente 11 dígitos numéricos.
 * - Rejeita sequências repetidas (00000000000 a 99999999999).
 * - Calcula 1º dígito verificador (pesos 10..2) e 2º dígito verificador (pesos 11..2)
 *   usando resto = soma % 11; dv = resto < 2 ? 0 : 11 - resto.
 */
export function isValidCpf(value: string | null | undefined): boolean {
  if (typeof value !== 'string') return false;
  const rawDigits = value.replace(/\D/g, '');
  if (rawDigits.length !== 11) {
    return false;
  }

  if (/^(\d)\1{10}$/.test(rawDigits)) {
    return false;
  }

  let sum1 = 0;
  for (let i = 0; i < 9; i += 1) {
    sum1 += Number(rawDigits[i]) * (10 - i);
  }
  const rem1 = sum1 % 11;
  const dv1 = rem1 < 2 ? 0 : 11 - rem1;
  if (dv1 !== Number(rawDigits[9])) {
    return false;
  }

  let sum2 = 0;
  for (let i = 0; i < 10; i += 1) {
    sum2 += Number(rawDigits[i]) * (11 - i);
  }
  const rem2 = sum2 % 11;
  const dv2 = rem2 < 2 ? 0 : 11 - rem2;
  return dv2 === Number(rawDigits[10]);
}

/**
 * Mascara parcialmente o CPF para exibição segura (ex: ***.456.789-**).
 */
export function maskCpfDisplay(value: string | null | undefined): string {
  const digits = cleanCpf(value);
  if (digits.length !== 11) {
    return '***.***.***-**';
  }
  return `***.${digits.slice(3, 6)}.${digits.slice(6, 9)}-**`;
}

/**
 * Sanitiza um CPF vindo do banco/perfil antes de preencher um campo editável.
 * Evita pré-preencher placeholders legados (ex.: PENDENTE-..., ***.456.789-**, BAN-...)
 * que causariam falso erro de "CPF inválido" ao editar nome ou telefone.
 */
export function sanitizeEditableCpfInput(
  value: string | null | undefined,
): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed || PLACEHOLDER_CPF_PATTERN.test(trimmed)) {
    return '';
  }
  const rawDigits = trimmed.replace(/\D/g, '');
  if (rawDigits.length !== 11 || !isValidCpf(rawDigits)) {
    return '';
  }
  return formatCpf(rawDigits);
}
