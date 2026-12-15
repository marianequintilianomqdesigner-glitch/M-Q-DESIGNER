import type { ReactNode } from 'react';
import type { UserRole } from '../../types/database';

export interface ClientFirstLoginGuardProps {
  readonly userId: string;
  readonly userRole: UserRole;
  readonly userName: string;
  readonly onSignOut: () => Promise<void> | void;
  readonly onPhoneUpdated?: (newPhone: string) => void;
  readonly children: ReactNode;
}

/**
 * Verificação de primeiro login migrada para Gmail + Web Push PWA.
 * O bloqueio por código de WhatsApp foi desativado definitivamente,
 * liberando o acesso imediato da cliente após confirmação de e-mail.
 */
export function ClientFirstLoginGuard({ children }: ClientFirstLoginGuardProps) {
  return <>{children}</>;
}
