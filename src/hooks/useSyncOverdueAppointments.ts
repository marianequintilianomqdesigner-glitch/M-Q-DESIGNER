/**
 * Controle manual de status: a plataforma não altera status de agendamentos
 * automaticamente por temporizador em segundo plano.
 * Mantido como hook no-op para preservar compatibilidade com os consumidores.
 */
interface UseSyncOverdueAppointmentsOptions {
  readonly enabled: boolean;
  readonly sessionToken?: string | null;
  readonly onSynced?: (suspendedCount: number) => void;
  readonly intervalMs?: number;
}

export function useSyncOverdueAppointments(
  _options: UseSyncOverdueAppointmentsOptions,
): void {
  // Intencionalmente inativo: alterações de status são 100% manuais pelo administrador.
}
