/**
 * Utilitários puros de validação e máscaras (CPF oficial, telefone nacional/internacional, e-mail e senha).
 * Compartilhados com segurança entre frontend e testes unitários.
 */

export function stripDigits(value: string): string {
  return value.replace(/\D/g, '');
}

/**
 * Aplica máscara oficial de CPF: 000.000.000-00.
 */
export function formatCpf(value: string): string {
  const digits = stripDigits(value).slice(0, 11);
  if (digits.length <= 3) return digits;
  if (digits.length <= 6) return `${digits.slice(0, 3)}.${digits.slice(3)}`;
  if (digits.length <= 9) {
    return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6)}`;
  }
  return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9)}`;
}

/**
 * Valida CPF com cálculo oficial dos dois dígitos verificadores (Receita Federal).
 */
export function isValidCpf(value: string): boolean {
  const digits = stripDigits(value);
  if (digits.length !== 11) {
    return false;
  }

  // Rejeita sequências repetidas inválidas (000.000.000-00, 111.111.111-11, etc.)
  if (/^(\d)\1{10}$/.test(digits)) {
    return false;
  }

  const calcDigit = (sliceLength: number, startWeight: number): number => {
    let sum = 0;
    for (let i = 0; i < sliceLength; i += 1) {
      sum += Number(digits[i]) * (startWeight - i);
    }
    const remainder = (sum * 10) % 11;
    return remainder === 10 ? 0 : remainder;
  };

  const firstCheck = calcDigit(9, 10);
  if (firstCheck !== Number(digits[9])) {
    return false;
  }

  const secondCheck = calcDigit(10, 11);
  return secondCheck === Number(digits[10]);
}

/**
 * Mascara parcialmente o CPF para exibição segura (ex: ***.456.789-**).
 */
export function maskCpfDisplay(value: string): string {
  const digits = stripDigits(value);
  if (digits.length !== 11) {
    return '***.***.***-**';
  }
  return `***.${digits.slice(3, 6)}.${digits.slice(6, 9)}-**`;
}

/**
 * Aplica máscara de telefone nacional (DDD + 8/9 dígitos) ou internacional (+DDI ...).
 */
export function formatPhone(value: string): string {
  const trimmed = value.trim();
  const hasPlus = trimmed.startsWith('+');
  const digits = stripDigits(trimmed).slice(0, 15);

  if (digits.length === 0) {
    return hasPlus ? '+' : '';
  }

  // Formato internacional explícito (+55 ou outros DDIs)
  if (hasPlus || digits.length > 11) {
    if (digits.startsWith('55')) {
      const ddi = digits.slice(0, 2);
      const ddd = digits.slice(2, 4);
      const local = digits.slice(4, 13);
      if (digits.length <= 2) return `+${ddi}`;
      if (digits.length <= 4) return `+${ddi} (${ddd}`;
      if (local.length <= 4) return `+${ddi} (${ddd}) ${local}`;
      if (local.length <= 8) {
        return `+${ddi} (${ddd}) ${local.slice(0, 4)}-${local.slice(4)}`;
      }
      return `+${ddi} (${ddd}) ${local.slice(0, 5)}-${local.slice(5, 9)}`;
    }

    const ddi = digits.slice(0, Math.min(3, digits.length));
    const rest = digits.slice(ddi.length);
    if (!rest) return `+${ddi}`;
    if (rest.length <= 4) return `+${ddi} ${rest}`;
    return `+${ddi} ${rest.slice(0, 4)}-${rest.slice(4, 12)}`;
  }

  // Formato nacional padrão Brasil
  if (digits.length <= 2) return `(${digits}`;
  if (digits.length <= 6) return `(${digits.slice(0, 2)}) ${digits.slice(2)}`;
  if (digits.length <= 10) {
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  }
  return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7, 11)}`;
}

export function isValidPhone(value: string): boolean {
  const digits = stripDigits(value);
  return digits.length >= 10 && digits.length <= 15;
}

export function maskPhoneDisplay(value: string): string {
  const digits = stripDigits(value);
  if (digits.length < 4) {
    return '(**) *****-****';
  }
  return `(**) *****-${digits.slice(-4)}`;
}

export function isValidEmail(value: string): boolean {
  const normalized = value.trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(normalized);
}

export const CLIENT_PASSWORD_MIN_LENGTH = 4;
export const CLIENT_PASSWORD_MAX_LENGTH = 64;

const CLIENT_AUTH_COMPAT_PREFIX = 'Mq!9a:';

/**
 * Validação simplificada para senhas de CLIENTES:
 * - Mínimo de 4 caracteres (máximo de 72 por limite do bcrypt);
 * - Permite apenas números (ex.: 1234), apenas letras (ex.: mari) ou qualquer combinação.
 */
export function validateClientPassword(password: string): {
  readonly valid: boolean;
  readonly reason?: string;
} {
  if (password.length < CLIENT_PASSWORD_MIN_LENGTH) {
    return {
      valid: false,
      reason: `A senha deve ter no mínimo ${CLIENT_PASSWORD_MIN_LENGTH} caracteres.`,
    };
  }
  if (password.trim().length < CLIENT_PASSWORD_MIN_LENGTH) {
    return {
      valid: false,
      reason: `A senha deve ter no mínimo ${CLIENT_PASSWORD_MIN_LENGTH} caracteres válidos (sem usar apenas espaços).`,
    };
  }
  if (password.length > CLIENT_PASSWORD_MAX_LENGTH) {
    return {
      valid: false,
      reason: `A senha deve ter no máximo ${CLIENT_PASSWORD_MAX_LENGTH} caracteres.`,
    };
  }
  return { valid: true };
}

/**
 * Indica se a senha simplificada do cliente precisa de envelope de compatibilidade
 * para atender ao piso mínimo de caracteres/complexidade do Supabase Auth (GoTrue),
 * preservando 100% de compatibilidade com senhas fortes já existentes (>= 8 chars com letras e números).
 */
export function needsSupabasePasswordEnvelope(password: string): boolean {
  return (
    password.length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password)
  );
}

/**
 * Converte deterministicamente senhas simples de cliente (ex.: "1234", "mari", "123456")
 * para um formato sempre aceito pelo Supabase Auth sem alterar a senha digitada pela cliente.
 * Senhas já fortes (>= 8 caracteres com letras e números) permanecem inalteradas.
 */
export function encodeClientPasswordForSupabase(password: string): string {
  if (!needsSupabasePasswordEnvelope(password)) {
    return password;
  }
  return `${CLIENT_AUTH_COMPAT_PREFIX}${password}`;
}

/**
 * Validação forte mantida para contas administrativas (owner/admin).
 */
export function validatePasswordStrength(password: string): {
  readonly valid: boolean;
  readonly reason?: string;
} {
  if (password.length < 8) {
    return { valid: false, reason: 'A senha deve ter no mínimo 8 caracteres.' };
  }
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    return {
      valid: false,
      reason: 'A senha deve combinar letras e números.',
    };
  }
  return { valid: true };
}

