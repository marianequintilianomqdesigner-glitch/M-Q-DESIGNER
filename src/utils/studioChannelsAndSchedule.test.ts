import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OFFICIAL_STUDIO_INSTAGRAM_URL,
  OFFICIAL_STUDIO_WHATSAPP_URL,
  buildClientOfficialWhatsAppMessage,
  buildOfficialWhatsAppLaunchUrl,
  isAppointmentActiveForManagement,
  isIsoDatePast,
  isSlotTimePast,
  normalizeDayScheduleDetailedRpc,
  normalizeStudioContactLinks,
} from './studioChannelsAndSchedule';

test('normalizeStudioContactLinks preserva links oficiais e rejeita dominios maliciosos', () => {
  const fallback = normalizeStudioContactLinks(null);
  assert.equal(fallback.whatsappOfficialLink, OFFICIAL_STUDIO_WHATSAPP_URL);
  assert.equal(fallback.instagramOfficialUrl, OFFICIAL_STUDIO_INSTAGRAM_URL);

  const valid = normalizeStudioContactLinks({
    whatsapp_official_link: 'https://wa.me/message/HAYNZGWGHWPUM1',
    instagram_official_url:
      'https://www.instagram.com/mari_naildesigner16?cnvx=NGRzbnp6ZGI2MDBl',
  });
  assert.equal(valid.whatsappOfficialLink, OFFICIAL_STUDIO_WHATSAPP_URL);
  assert.equal(valid.instagramOfficialUrl, OFFICIAL_STUDIO_INSTAGRAM_URL);

  const injected = normalizeStudioContactLinks({
    whatsapp_official_link: 'javascript:alert(1)',
    instagram_official_url: 'https://evil.example.com/phish',
  });
  assert.equal(injected.whatsappOfficialLink, OFFICIAL_STUDIO_WHATSAPP_URL);
  assert.equal(injected.instagramOfficialUrl, OFFICIAL_STUDIO_INSTAGRAM_URL);
});

test('buildClientOfficialWhatsAppMessage e buildOfficialWhatsAppLaunchUrl montam saudacao personalizada com URL segura', () => {
  const msg = buildClientOfficialWhatsAppMessage('  Camila   Ferreira  ');
  assert.ok(msg.includes('Camila Ferreira'));
  assert.ok(msg.includes('Mariane Quintiliano'));

  // wa.me/message/* preserva URL exata (sem quebrar com ?text=)
  const launchBusiness = buildOfficialWhatsAppLaunchUrl(
    OFFICIAL_STUDIO_WHATSAPP_URL,
    msg,
  );
  assert.equal(launchBusiness, OFFICIAL_STUDIO_WHATSAPP_URL);

  // wa.me/<numero> anexa ?text= com segurança
  const launchNumber = buildOfficialWhatsAppLaunchUrl(
    'https://wa.me/5569993626777',
    msg,
  );
  assert.ok(launchNumber.startsWith('https://wa.me/5569993626777?text='));
});

test('normalizeDayScheduleDetailedRpc classifica slots available, booked, blocked e past e detecta dia inteiro bloqueado', () => {
  const payload = normalizeDayScheduleDetailedRpc(
    {
      date: '2026-12-20',
      is_full_day_blocked: false,
      slots: [
        {
          start_time: '09:00',
          end_time: '10:30',
          period: 'morning',
          slot_status: 'available',
        },
        {
          start_time: '12:00',
          end_time: '13:00',
          period: 'afternoon',
          slot_status: 'blocked',
          block_type: 'time_range',
          block_reason: 'Intervalo de almoco',
        },
        {
          start_time: '14:00',
          end_time: '15:30',
          period: 'afternoon',
          slot_status: 'booked',
          client_name: 'Ana Paula',
        },
      ],
    },
    '2026-12-20',
    '2026-12-20',
    10 * 60, // 10:00 no fuso do estúdio
  );

  assert.equal(payload.isPastDate, false);
  assert.equal(payload.isFullDayBlocked, false);
  assert.equal(payload.slots.length, 3);
  // 09:00 já passou em relação às 10:00 -> marcado automaticamente como 'past'
  assert.equal(payload.slots[0]?.status, 'past');
  assert.equal(payload.slots[1]?.status, 'blocked');
  assert.equal(payload.slots[1]?.blockReason, 'Intervalo de almoco');
  assert.equal(payload.slots[2]?.status, 'booked');

  const fullBlocked = normalizeDayScheduleDetailedRpc(
    {
      date: '2026-12-25',
      is_full_day_blocked: true,
      full_day_block_reason: 'Feriado de Natal',
      slots: [],
    },
    '2026-12-25',
    '2026-12-20',
    600,
  );
  assert.equal(fullBlocked.isFullDayBlocked, true);
  assert.equal(fullBlocked.fullDayBlockReason, 'Feriado de Natal');
});

test('isIsoDatePast, isSlotTimePast e isAppointmentActiveForManagement aplicam regras estritas', () => {
  assert.equal(isIsoDatePast('2026-12-18', '2026-12-19'), true);
  assert.equal(isIsoDatePast('2026-12-19', '2026-12-19'), false);
  assert.equal(isSlotTimePast('2026-12-19', '09:00', '2026-12-19', 10 * 60), true);
  assert.equal(isSlotTimePast('2026-12-19', '11:00', '2026-12-19', 10 * 60), false);

  assert.equal(isAppointmentActiveForManagement('confirmed'), true);
  assert.equal(isAppointmentActiveForManagement('pending'), true);
  assert.equal(isAppointmentActiveForManagement('suspended'), true);
  assert.equal(isAppointmentActiveForManagement('rescheduled'), true);
  assert.equal(isAppointmentActiveForManagement('missed_deadline'), true);
  assert.equal(isAppointmentActiveForManagement('no_show'), true);
  assert.equal(isAppointmentActiveForManagement('completed'), false);
  assert.equal(isAppointmentActiveForManagement('cancelled'), false);
  assert.equal(isAppointmentActiveForManagement('cancelled_by_client'), false);
  assert.equal(isAppointmentActiveForManagement('cancelled_by_admin'), false);
});
