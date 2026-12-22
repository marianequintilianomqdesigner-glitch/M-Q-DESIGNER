import type { UserRole } from '../types/database.ts';
import { getAdminRoleLabel } from './genderLabels.ts';

function looksLikeEmail(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.includes('@') || /^[^\s@]+\.[^\s@]+$/.test(trimmed);
}

function titleCaseWord(word: string): string {
  if (!word) return '';
  return word.charAt(0).toLocaleUpperCase('pt-BR') + word.slice(1).toLocaleLowerCase('pt-BR');
}

function formatNameFromEmailPrefix(email: string): string {
  const localPart = email.split('@')[0] ?? '';
  const cleaned = localPart
    .replace(/[._-]+/g, ' ')
    .replace(/\d+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return '';

  const parts = cleaned.split(' ').filter((part) => part.length >= 2);
  if (parts.length === 0) return '';
  if (parts.length === 1 && parts[0].length > 18) {
    return '';
  }
  return parts.slice(0, 3).map(titleCaseWord).join(' ');
}

/**
 * Resolve sempre o nome real para o título principal da tela de Conta,
 * garantindo que um e-mail longo/cortado nunca apareça como título principal.
 */
export function resolveAccountDisplayName(
  fullName: string | null | undefined,
  email: string | null | undefined,
  role: UserRole,
  gender?: 'M' | 'F' | null,
): string {
  const cleanName = (fullName ?? '').trim();
  const cleanEmail = (email ?? '').trim().toLowerCase();

  if (cleanName && !looksLikeEmail(cleanName)) {
    return cleanName;
  }

  if (role === 'owner') {
    if (cleanEmail.startsWith('mariane') || cleanName.toLowerCase().startsWith('mariane')) {
      return 'Mariane Quintiliano';
    }
    return 'Mariane Quintiliano';
  }

  const derived = formatNameFromEmailPrefix(cleanEmail || cleanName);
  if (derived) return derived;

  return role === 'admin'
    ? getAdminRoleLabel('admin', { fullName: cleanName, gender })
    : 'Cliente';
}

/**
 * Extrai até 2 iniciais maiúsculas para o avatar dourado da conta.
 */
export function getAccountInitials(displayName: string): string {
  const parts = displayName
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0);
  if (parts.length === 0) return 'MQ';
  if (parts.length === 1) {
    return parts[0].slice(0, 2).toLocaleUpperCase('pt-BR');
  }
  return `${parts[0][0] ?? ''}${parts[parts.length - 1][0] ?? ''}`.toLocaleUpperCase('pt-BR');
}
