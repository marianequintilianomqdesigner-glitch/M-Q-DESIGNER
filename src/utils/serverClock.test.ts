import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SERVER_TIMEZONE,
  formatLiveServerClock,
  normalizeServerClockPayload,
  resolveShiftAndGreetingForTime,
} from './serverClock';

test('normalizeServerClockPayload normaliza contrato do servidor e rejeita payload invalido', () => {
  const valid = normalizeServerClockPayload({
    server_now_iso: '2026-12-19T17:04:00.000Z',
    server_epoch_ms: 1797700000000,
    timezone_iana: 'America/Porto_Velho',
    shift: 'afternoon',
    greeting: 'Boa tarde',
  });
  assert.ok(valid);
  assert.equal(valid.timezone_iana, 'America/Porto_Velho');
  assert.equal(valid.shift, 'afternoon');
  assert.equal(valid.greeting, 'Boa tarde');

  // Fuso invalido cai de forma segura no fuso padrao interno
  const fallbackZone = normalizeServerClockPayload({
    server_now_iso: '2026-12-19T15:00:00.000Z',
    server_epoch_ms: Date.parse('2026-12-19T15:00:00.000Z'),
    timezone_iana: 'Invalid/Zone_XYZ',
  });
  assert.ok(fallbackZone);
  assert.equal(fallbackZone.timezone_iana, DEFAULT_SERVER_TIMEZONE);

  assert.equal(normalizeServerClockPayload(null), null);
  assert.equal(normalizeServerClockPayload({}), null);
});

test('resolveShiftAndGreetingForTime recalcula turnos corretamente no fuso interno oculto (UTC-4)', () => {
  // 09:00 UTC = 05:00 em America/Porto_Velho (inicio da manha)
  const morningStart = resolveShiftAndGreetingForTime(
    new Date('2026-12-19T09:00:00.000Z'),
    DEFAULT_SERVER_TIMEZONE,
  );
  assert.equal(morningStart.shift, 'morning');
  assert.equal(morningStart.greeting, 'Bom dia');

  // 15:59 UTC = 11:59 (fim da manha)
  const morningEnd = resolveShiftAndGreetingForTime(
    new Date('2026-12-19T15:59:00.000Z'),
    DEFAULT_SERVER_TIMEZONE,
  );
  assert.equal(morningEnd.shift, 'morning');
  assert.equal(morningEnd.greeting, 'Bom dia');

  // 16:00 UTC = 12:00 (inicio da tarde)
  const afternoonStart = resolveShiftAndGreetingForTime(
    new Date('2026-12-19T16:00:00.000Z'),
    DEFAULT_SERVER_TIMEZONE,
  );
  assert.equal(afternoonStart.shift, 'afternoon');
  assert.equal(afternoonStart.greeting, 'Boa tarde');

  // 22:00 UTC = 18:00 (inicio da noite)
  const nightStart = resolveShiftAndGreetingForTime(
    new Date('2026-12-19T22:00:00.000Z'),
    DEFAULT_SERVER_TIMEZONE,
  );
  assert.equal(nightStart.shift, 'night');
  assert.equal(nightStart.greeting, 'Boa noite');

  // 08:59 UTC = 04:59 (madrugada ainda e noite)
  const lateNight = resolveShiftAndGreetingForTime(
    new Date('2026-12-19T08:59:00.000Z'),
    DEFAULT_SERVER_TIMEZONE,
  );
  assert.equal(lateNight.shift, 'night');
  assert.equal(lateNight.greeting, 'Boa noite');
});

test('formatLiveServerClock formata HH:MM:SS e data em pt-BR sem nunca vazar nome de cidade ou fuso', () => {
  // 2026-12-19T17:04:12Z => 13:04:12 em UTC-4
  const snapshot = formatLiveServerClock(
    Date.parse('2026-12-19T17:04:12.000Z'),
    DEFAULT_SERVER_TIMEZONE,
    true,
  );

  assert.equal(snapshot.timeWithSeconds, '13:04:12');
  assert.equal(snapshot.timeCompact, '13:04');
  assert.equal(snapshot.shift, 'afternoon');
  assert.equal(snapshot.greeting, 'Boa tarde');
  assert.match(snapshot.dateShortDayMonth, /19 dez/i);
  assert.equal(snapshot.dateWeekdayNumeric, 'Sábado, 19/12/2026');

  const combinedUiStrings = [
    snapshot.greeting,
    snapshot.timeWithSeconds,
    snapshot.timeCompact,
    snapshot.dateCompact,
    snapshot.dateShortDayMonth,
    snapshot.dateFull,
    snapshot.dateWeekdayNumeric,
  ].join(' ');

  assert.doesNotMatch(
    combinedUiStrings,
    /porto\s*velho|manaus|america|gmt|utc|-04:00/i,
  );
});
