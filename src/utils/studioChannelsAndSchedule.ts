/**
 * Regras puras para:
 * - Canais oficiais do estúdio (WhatsApp e Instagram) com validação estrita de URL.
 * - Classificação detalhada de horários (`available` | `booked` | `blocked` | `past`)
 *   e verificação de datas/horários passados no fuso de Manaus/Porto Velho (UTC-4).
 * - Filtragem estrita da tela ativa de Gestão de Agendamentos (apenas ativos).
 */

import { isAppointmentActiveInSchedule } from './appointmentArchiveRules';
import { CLOSED_DAY_REASON } from './workingDays';

export const OFFICIAL_STUDIO_WHATSAPP_URL =
  'https://wa.me/message/HAYNZGWGHWPUM1';
export const OFFICIAL_STUDIO_INSTAGRAM_URL =
  'https://www.instagram.com/mari_naildesigner16?cnvx=NGRzbnp6ZGI2MDBl';

export interface StudioOfficialContactLinks {
  readonly whatsappOfficialLink: string;
  readonly instagramOfficialUrl: string;
}

export type StudioContactLinks = StudioOfficialContactLinks;

export const DEFAULT_STUDIO_CONTACT_LINKS: StudioOfficialContactLinks = {
  whatsappOfficialLink: OFFICIAL_STUDIO_WHATSAPP_URL,
  instagramOfficialUrl: OFFICIAL_STUDIO_INSTAGRAM_URL,
};

const ALLOWED_WHATSAPP_HOSTS = new Set([
  'wa.me',
  'api.whatsapp.com',
  'www.whatsapp.com',
  'whatsapp.com',
]);

const ALLOWED_INSTAGRAM_HOSTS = new Set([
  'instagram.com',
  'www.instagram.com',
  'm.instagram.com',
]);

export function sanitizeOfficialExternalUrl(
  rawUrl: unknown,
  allowedHosts: ReadonlySet<string>,
  fallbackUrl: string,
): string {
  if (typeof rawUrl !== 'string') return fallbackUrl;
  const trimmed = rawUrl.trim();
  if (!trimmed) return fallbackUrl;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return fallbackUrl;
    const host = parsed.hostname.toLowerCase();
    if (!allowedHosts.has(host)) return fallbackUrl;
    return parsed.toString();
  } catch {
    return fallbackUrl;
  }
}

export function normalizeStudioContactLinks(
  raw: unknown,
): StudioOfficialContactLinks {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_STUDIO_CONTACT_LINKS };
  }
  const rec = raw as Record<string, unknown>;
  const whatsappOfficialLink = sanitizeOfficialExternalUrl(
    rec.whatsapp_official_link ?? rec.whatsappOfficialLink,
    ALLOWED_WHATSAPP_HOSTS,
    OFFICIAL_STUDIO_WHATSAPP_URL,
  );
  const instagramOfficialUrl = sanitizeOfficialExternalUrl(
    rec.instagram_official_url ?? rec.instagramOfficialUrl,
    ALLOWED_INSTAGRAM_HOSTS,
    OFFICIAL_STUDIO_INSTAGRAM_URL,
  );
  return { whatsappOfficialLink, instagramOfficialUrl };
}

export function buildClientOfficialWhatsAppMessage(clientName: string): string {
  const cleanName = clientName.trim().replace(/\s+/g, ' ') || 'cliente cadastrada';
  return `Olá, Mariane! Sou ${cleanName}, cliente cadastrada no aplicativo Mariane Quintiliano — Nail Designer, e gostaria de falar com você pelo atendimento oficial.`;
}

/**
 * Links `wa.me/message/...` do WhatsApp Business não aceitam `?text=` em alguns
 * aparelhos móveis (podem redirecionar incorretamente), enquanto `wa.me/<numero>`
 * aceita `?text=`. Portanto mantemos o link oficial exato para `wa.me/message/*`
 * (garantindo a cópia automática no clipboard) e anexamos `?text=` quando o link
 * for numérico ou `api.whatsapp.com/send`.
 */
export function buildOfficialWhatsAppLaunchUrl(
  officialUrl: string,
  greetingText: string,
): string {
  const safeBase = sanitizeOfficialExternalUrl(
    officialUrl,
    ALLOWED_WHATSAPP_HOSTS,
    OFFICIAL_STUDIO_WHATSAPP_URL,
  );
  try {
    const parsed = new URL(safeBase);
    if (parsed.pathname.toLowerCase().startsWith('/message/')) {
      return parsed.toString();
    }
    parsed.searchParams.set('text', greetingText);
    return parsed.toString();
  } catch {
    return OFFICIAL_STUDIO_WHATSAPP_URL;
  }
}

export type DetailedSlotStatus = 'available' | 'booked' | 'blocked' | 'past';

export interface DetailedScheduleSlot {
  readonly startTime: string;
  readonly endTime: string;
  readonly period: 'morning' | 'afternoon' | 'night';
  readonly status: DetailedSlotStatus;
  readonly blockReason: string | null;
  readonly blockType: string | null;
  readonly blockStartTime?: string | null;
  readonly blockEndTime?: string | null;
  readonly bookingClientName?: string | null;
  readonly bookingServiceName?: string | null;
}

export interface DayScheduleDetailedPayload {
  readonly date: string;
  readonly isPastDate: boolean;
  readonly isFullDayBlocked: boolean;
  readonly fullDayBlockReason: string | null;
  /** Dia configurado como fechado em Dias de Atendimento (working_days_config). */
  readonly isClosedDay: boolean;
  readonly closedReason: string | null;
  readonly slots: readonly DetailedScheduleSlot[];
}

export type DetailedDaySchedulePayload = DayScheduleDetailedPayload;

export function parseTimeToMinutes(rawTime: string): number {
  const cleaned = String(rawTime ?? '').trim().slice(0, 5);
  const [hStr, mStr] = cleaned.split(':');
  const h = Number(hStr);
  const m = Number(mStr);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return 0;
  return h * 60 + m;
}

export function formatMinutesToHHMM(totalMinutes: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(totalMinutes)));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function inferPeriodFromTime(
  hhmm: string,
): 'morning' | 'afternoon' | 'night' {
  const minutes = parseTimeToMinutes(hhmm);
  if (minutes < 12 * 60) return 'morning';
  if (minutes < 18 * 60) return 'afternoon';
  return 'night';
}

export function getCurrentManausDateAndMinutes(now: Date = new Date()): {
  readonly todayIso: string;
  readonly nowMinutes: number;
} {
  try {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Porto_Velho',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    const parts = formatter.formatToParts(now);
    const get = (type: string) =>
      parts.find((p) => p.type === type)?.value ?? '00';
    const todayIso = `${get('year')}-${get('month')}-${get('day')}`;
    const hour = Number(get('hour')) % 24;
    const minute = Number(get('minute'));
    return {
      todayIso,
      nowMinutes: hour * 60 + minute,
    };
  } catch {
    const utcMinus4 = new Date(now.getTime() - 4 * 60 * 60 * 1000);
    const y = utcMinus4.getUTCFullYear();
    const m = String(utcMinus4.getUTCMonth() + 1).padStart(2, '0');
    const d = String(utcMinus4.getUTCDate()).padStart(2, '0');
    return {
      todayIso: `${y}-${m}-${d}`,
      nowMinutes: utcMinus4.getUTCHours() * 60 + utcMinus4.getUTCMinutes(),
    };
  }
}

export function isIsoDatePast(dateIso: string, todayIso: string): boolean {
  if (!dateIso || !todayIso) return false;
  return dateIso.slice(0, 10) < todayIso.slice(0, 10);
}

export function isSlotTimePast(
  dateIso: string,
  startTimeHHMM: string,
  todayIso: string,
  nowMinutes: number,
): boolean {
  if (isIsoDatePast(dateIso, todayIso)) return true;
  if (dateIso.slice(0, 10) > todayIso.slice(0, 10)) return false;
  return parseTimeToMinutes(startTimeHHMM) <= nowMinutes;
}

export function isStudioDateInPast(
  dateIso: string,
  todayIso?: string,
): boolean {
  const refToday = todayIso ?? getCurrentManausDateAndMinutes().todayIso;
  return isIsoDatePast(dateIso, refToday);
}

export function isStudioSlotTimeInPast(
  dateIso: string,
  timeHHMM: string,
  now: Date = new Date(),
): boolean {
  const { todayIso, nowMinutes } = getCurrentManausDateAndMinutes(now);
  return isSlotTimePast(dateIso, timeHHMM, todayIso, nowMinutes);
}

export function normalizeDetailedSlotStatus(raw: unknown): DetailedSlotStatus {
  const val = String(raw ?? '').trim().toLowerCase();
  if (val === 'available' || val === 'free') return 'available';
  if (val === 'blocked') return 'blocked';
  if (val === 'past' || val === 'expired') return 'past';
  return 'booked';
}

export function normalizeDayScheduleDetailedRpc(
  raw: unknown,
  fallbackDate: string,
  todayIso?: string,
  nowMinutes?: number,
): DayScheduleDetailedPayload {
  const manausNow =
    todayIso !== undefined && nowMinutes !== undefined
      ? { todayIso, nowMinutes }
      : getCurrentManausDateAndMinutes();
  const effectiveToday = todayIso ?? manausNow.todayIso;
  const effectiveNowMinutes = nowMinutes ?? manausNow.nowMinutes;
  const pastDate = isIsoDatePast(fallbackDate, effectiveToday);
  if (!raw || typeof raw !== 'object') {
    return {
      date: fallbackDate,
      isPastDate: pastDate,
      isFullDayBlocked: false,
      fullDayBlockReason: null,
      isClosedDay: false,
      closedReason: null,
      slots: [],
    };
  }

  // Aceita tanto retorno objeto { is_full_day_blocked, slots: [...] } quanto array direto de slots
  const isArrayPayload = Array.isArray(raw);
  const rec = isArrayPayload ? {} : (raw as Record<string, unknown>);
  const rawSlots = isArrayPayload
    ? raw
    : Array.isArray(rec.slots)
      ? rec.slots
      : Array.isArray(rec.items)
        ? rec.items
        : [];

  let isFullDayBlocked = Boolean(
    rec.is_full_day_blocked ?? rec.isFullDayBlocked ?? false,
  );
  let fullDayBlockReason: string | null =
    typeof rec.full_day_block_reason === 'string' &&
    rec.full_day_block_reason.trim()
      ? rec.full_day_block_reason.trim()
      : typeof rec.block_reason === 'string' && rec.block_reason.trim()
        ? rec.block_reason.trim()
        : null;

  const isClosedDay = Boolean(
    rec.is_closed_day ?? rec.isClosedDay ?? false,
  );
  const closedReason: string | null =
    typeof rec.closed_reason === 'string' && rec.closed_reason.trim()
      ? rec.closed_reason.trim()
      : typeof rec.closedReason === 'string' && rec.closedReason.trim()
        ? rec.closedReason.trim()
        : isClosedDay
          ? CLOSED_DAY_REASON
          : null;

  const slots: DetailedScheduleSlot[] = rawSlots
    .filter(
      (item): item is Record<string, unknown> =>
        Boolean(item && typeof item === 'object'),
    )
    .map((item) => {
      const startTime = String(
        item.start_time ?? item.slot_start ?? item.startTime ?? '',
      ).slice(0, 5);
      const endTime = String(
        item.end_time ?? item.slot_end ?? item.endTime ?? '',
      ).slice(0, 5);
      const rawPeriod = String(item.period ?? '').toLowerCase();
      const period: 'morning' | 'afternoon' | 'night' =
        rawPeriod === 'morning' ||
        rawPeriod === 'afternoon' ||
        rawPeriod === 'night'
          ? rawPeriod
          : inferPeriodFromTime(startTime);

      let status = normalizeDetailedSlotStatus(
        item.slot_status ?? item.status,
      );
      if (
        status === 'available' &&
        isSlotTimePast(fallbackDate, startTime, effectiveToday, effectiveNowMinutes)
      ) {
        status = 'past';
      }

      const blockReason =
        typeof item.block_reason === 'string' && item.block_reason.trim()
          ? item.block_reason.trim()
          : null;
      const blockType =
        typeof item.block_type === 'string' && item.block_type.trim()
          ? item.block_type.trim()
          : null;
      if (blockType === 'full_day' && status === 'blocked') {
        isFullDayBlocked = true;
        if (!fullDayBlockReason && blockReason) {
          fullDayBlockReason = blockReason;
        }
      }

      return {
        startTime,
        endTime: endTime || startTime,
        period,
        status,
        blockReason,
        blockType,
        blockStartTime:
          typeof item.block_start_time === 'string'
            ? item.block_start_time.slice(0, 5)
            : null,
        blockEndTime:
          typeof item.block_end_time === 'string'
            ? item.block_end_time.slice(0, 5)
            : null,
        bookingClientName:
          typeof item.client_name === 'string' && item.client_name.trim()
            ? item.client_name.trim()
            : null,
        bookingServiceName:
          typeof item.service_name === 'string' && item.service_name.trim()
            ? item.service_name.trim()
            : null,
      };
    })
    .filter((slot) => Boolean(slot.startTime));

  return {
    date:
      typeof rec.date === 'string' && rec.date.trim()
        ? rec.date.slice(0, 10)
        : fallbackDate,
    isPastDate: pastDate,
    isFullDayBlocked,
    fullDayBlockReason,
    isClosedDay,
    closedReason,
    slots,
  };
}

/**
 * Na tela ativa de Gestão de Agendamentos exibimos TODOS os atendimentos não concluídos
 * e não cancelados (inclusive os de datas passadas que aguardam decisão).
 * Somente concluídos e cancelados explicitamente saem para Configurações > Arquivos.
 */
export function isAppointmentActiveForManagement(status: string): boolean {
  return isAppointmentActiveInSchedule({ status });
}
