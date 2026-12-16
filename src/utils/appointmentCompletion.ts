import type { CompletionPaymentMethod } from '../types/database.ts';
import { formatDateBR, formatTimeShort, getManausDateParts } from './scheduling.ts';

export interface CompletionPaymentMethodOption {
  readonly id: CompletionPaymentMethod;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
}

export const COMPLETION_PAYMENT_METHOD_OPTIONS: readonly CompletionPaymentMethodOption[] = [
  {
    id: 'pix',
    label: 'Pix',
    shortLabel: 'Pix',
    description: 'Recebido instantaneamente via Pix',
  },
  {
    id: 'cash',
    label: 'Dinheiro',
    shortLabel: 'Dinheiro',
    description: 'Recebido em espécie no estúdio',
  },
  {
    id: 'card',
    label: 'Cartão',
    shortLabel: 'Cartão',
    description: 'Débito ou crédito na maquininha',
  },
  {
    id: 'mixed',
    label: 'Pagamento Misto',
    shortLabel: 'Misto',
    description: 'Combinação de meios (ex.: Pix e dinheiro)',
  },
  {
    id: 'deferred',
    label: 'Pagamento em Outra Data',
    shortLabel: 'Outra Data',
    description: 'Cliente pagará na data combinada',
  },
] as const;

export const COMPLETION_PAYMENT_METHOD_LABELS: Record<CompletionPaymentMethod, string> = {
  pix: 'Pix',
  cash: 'Dinheiro',
  card: 'Cartão',
  mixed: 'Pagamento Misto',
  deferred: 'Pagamento em Outra Data',
};

export function formatCompletionPaymentMethodLabel(
  method: CompletionPaymentMethod | string | null | undefined,
): string {
  if (!method) return 'Não informado';
  if (method in COMPLETION_PAYMENT_METHOD_LABELS) {
    return COMPLETION_PAYMENT_METHOD_LABELS[method as CompletionPaymentMethod];
  }
  return 'Não informado';
}

export function isValidIsoDate(value: string | null | undefined): boolean {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  if (!y || !m || !d) return false;
  const check = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  return (
    check.getUTCFullYear() === y &&
    check.getUTCMonth() === m - 1 &&
    check.getUTCDate() === d
  );
}

/**
 * Retorna data e hora atuais no fuso oficial do estúdio (America/Manaus / America/Porto_Velho, UTC-4).
 */
export function getStudioNowParts(now: Date = new Date()): {
  readonly todayIso: string;
  readonly nowMinutes: number;
} {
  const parts = getManausDateParts(now);
  const todayIso = `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
  return {
    todayIso,
    nowMinutes: parts.hour * 60 + parts.minute,
  };
}

function parseStartTimeMinutes(startTime: string): number {
  const clean = formatTimeShort(startTime);
  const [hh, mm] = clean.split(':').map(Number);
  if (!Number.isFinite(hh) || !Number.isFinite(mm)) return 0;
  return Math.max(0, Math.min(23 * 60 + 59, hh * 60 + mm));
}

export interface EarlyCompletionCheckResult {
  readonly isEarly: boolean;
  readonly todayIso: string;
  readonly scheduledDate: string;
  readonly scheduledTimeShort: string;
  readonly alertMessage: string | null;
}

/**
 * Compara o horário local atual do estúdio com scheduledDate + startTime.
 * Espelha exatamente a regra do banco em `trg_enforce_appointment_completion_rules`.
 */
export function checkEarlyAppointmentCompletion(params: {
  readonly scheduledDate: string;
  readonly startTime: string;
  readonly now?: Date;
}): EarlyCompletionCheckResult {
  const { todayIso, nowMinutes } = getStudioNowParts(params.now);
  const scheduledDate = params.scheduledDate.slice(0, 10);
  const scheduledTimeShort = formatTimeShort(params.startTime);

  let isEarly = false;
  if (isValidIsoDate(scheduledDate)) {
    if (scheduledDate > todayIso) {
      isEarly = true;
    } else if (scheduledDate === todayIso) {
      const startMinutes = parseStartTimeMinutes(scheduledTimeShort);
      if (nowMinutes < startMinutes) {
        isEarly = true;
      }
    }
  }

  return {
    isEarly,
    todayIso,
    scheduledDate,
    scheduledTimeShort,
    alertMessage: isEarly
      ? `Atenção: este atendimento está agendado para ${formatDateBR(scheduledDate)} às ${scheduledTimeShort}. Você está concluindo antes do período agendado.`
      : null,
  };
}

export interface StrictCompletionDraft {
  readonly paymentMethod: CompletionPaymentMethod | null;
  readonly amountPaid: number;
  readonly paymentDueDate: string;
  readonly isEarly: boolean;
  readonly actualCompletionDate: string;
  readonly confirmEarlyCompletion: boolean;
  readonly todayIso: string;
}

export interface StrictCompletionValidation {
  readonly valid: boolean;
  readonly errors: readonly string[];
  readonly firstError: string | null;
}

/**
 * Validação pura de todos os pré-requisitos obrigatórios antes de chamar
 * `admin_complete_appointment_strict`.
 */
export function validateStrictCompletionDraft(
  draft: StrictCompletionDraft,
): StrictCompletionValidation {
  const errors: string[] = [];

  if (!draft.paymentMethod) {
    errors.push('Selecione explicitamente a forma de pagamento.');
  } else if (draft.paymentMethod === 'deferred') {
    if (!isValidIsoDate(draft.paymentDueDate)) {
      errors.push('Informe a data combinada para receber o pagamento.');
    }
  } else {
    if (!Number.isFinite(draft.amountPaid) || draft.amountPaid <= 0) {
      errors.push('Informe um valor recebido maior que zero.');
    }
  }

  if (draft.isEarly) {
    if (!isValidIsoDate(draft.actualCompletionDate)) {
      errors.push('Informe a data real em que o atendimento foi realizado.');
    } else if (draft.actualCompletionDate > draft.todayIso) {
      errors.push('A data real da conclusão não pode ser no futuro.');
    }
    if (!draft.confirmEarlyCompletion) {
      errors.push(
        'Confirme que o atendimento foi realmente realizado nesta data para concluir antecipadamente.',
      );
    }
  } else if (
    draft.actualCompletionDate &&
    isValidIsoDate(draft.actualCompletionDate) &&
    draft.actualCompletionDate > draft.todayIso
  ) {
    errors.push('A data real da conclusão não pode ser no futuro.');
  }

  return {
    valid: errors.length === 0,
    errors,
    firstError: errors[0] ?? null,
  };
}

/**
 * Traduz códigos de erro emitidos pela trigger/RPC de conclusão e reversão.
 */
export function parseStrictCompletionError(rawError: unknown): string {
  const message =
    rawError instanceof Error
      ? rawError.message
      : typeof rawError === 'object' &&
          rawError !== null &&
          'message' in rawError &&
          typeof (rawError as { message?: unknown }).message === 'string'
        ? (rawError as { message: string }).message
        : String(rawError ?? '');

  if (message.includes('PAYMENT_METHOD_REQUIRED')) {
    return 'Selecione uma forma de pagamento obrigatória antes de concluir o atendimento.';
  }
  if (message.includes('EARLY_COMPLETION_DATE_REQUIRED')) {
    return 'Para conclusão antecipada, informe a data real e marque a confirmação obrigatória.';
  }
  if (message.includes('ACTUAL_COMPLETION_DATE_IN_FUTURE')) {
    return 'A data real da conclusão não pode ser posterior à data de hoje.';
  }
  if (message.includes('PAYMENT_DUE_DATE_REQUIRED')) {
    return 'Informe a data combinada para pagamento em outra data.';
  }
  if (message.includes('APPOINTMENT_ALREADY_COMPLETED')) {
    return 'Este atendimento já foi concluído anteriormente.';
  }
  if (message.includes('APPOINTMENT_NOT_COMPLETED')) {
    return 'Apenas atendimentos concluídos podem ter a conclusão revertida.';
  }
  if (message.includes('APPOINTMENT_CANCELLED')) {
    return 'Não é possível concluir um agendamento cancelado ou excluído.';
  }
  if (message.includes('ACCESS_DENIED') || message.includes('Acesso restrito')) {
    return 'Acesso restrito à administração do estúdio.';
  }
  return message.trim() || 'Não foi possível finalizar a operação no momento.';
}
