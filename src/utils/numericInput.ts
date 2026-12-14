/**
 * Utilitários padronizados para campos numéricos em toda a plataforma.
 * Substitui `<input type="number">` por campos de texto com `inputMode` adequado,
 * eliminando setas nativas e captura acidental da roda do mouse durante rolagem.
 */

/**
 * Mantém apenas dígitos inteiros (0-9).
 */
export function sanitizeIntegerInput(raw: string, maxDigits = 4): string {
  const digits = raw.replace(/\D/g, '');
  return maxDigits > 0 ? digits.slice(0, maxDigits) : digits;
}

/**
 * Mantém dígitos e no máximo um separador decimal (vírgula ou ponto)
 * com até 2 casas decimais — ideal para valores monetários em Reais (R$).
 */
export function sanitizeDecimalInput(raw: string, maxIntegerDigits = 7): string {
  const cleaned = raw.replace(/[^\d.,]/g, '');
  let separatorIndex = -1;
  let separatorChar = '';

  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (ch === ',' || ch === '.') {
      separatorIndex = i;
      separatorChar = ch;
      break;
    }
  }

  if (separatorIndex === -1) {
    return cleaned.slice(0, maxIntegerDigits);
  }

  const intPart = cleaned
    .slice(0, separatorIndex)
    .replace(/\D/g, '')
    .slice(0, maxIntegerDigits);
  const decPart = cleaned
    .slice(separatorIndex + 1)
    .replace(/\D/g, '')
    .slice(0, 2);

  return `${intPart}${separatorChar}${decPart}`;
}

/**
 * Converte string numérica (aceitando vírgula ou ponto) em número finito.
 */
export function parseLocalizedNumber(raw: string, fallback = 0): number {
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  const normalized = trimmed.replace(',', '.');
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * Converte inteiro de string com clamping opcional.
 */
export function parseClampedInteger(
  raw: string,
  options: { readonly min?: number; readonly max?: number; readonly fallback?: number } = {},
): number {
  const { min = 0, max = Number.MAX_SAFE_INTEGER, fallback = 0 } = options;
  const digits = raw.replace(/\D/g, '');
  if (!digits) return fallback;
  const parsed = Number.parseInt(digits, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}
