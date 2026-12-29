import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { normalizeDayScheduleDetailedRpc } from './studioChannelsAndSchedule';
import {
  CLOSED_DAY_ERROR_MESSAGE,
  CLOSED_DAY_REASON,
  DEFAULT_WORKING_DAYS_CONFIG,
  buildWorkingDaysSavePayload,
  findWorkingDayForDate,
  getDayOfWeekForYmd,
  isDateClosedWorkingDay,
  isTimeOutsideWorkingWindow,
  parseWorkingDaysConfig,
  validateWorkingDaysForSave,
} from './workingDays';

const rootDir = path.resolve(
  path.dirname(new URL(import.meta.url).pathname),
  '../..',
);

function readRepoFile(relativePath: string): string {
  return fs.readFileSync(path.join(rootDir, relativePath), 'utf8');
}

test('workingDays: dia da semana de data AAAA-MM-DD sem influencia de fuso', () => {
  assert.equal(getDayOfWeekForYmd('2026-12-27'), 0); // Domingo
  assert.equal(getDayOfWeekForYmd('2026-12-30'), 3); // Quarta
  assert.equal(getDayOfWeekForYmd('2027-01-01'), 5); // Sexta
  assert.equal(getDayOfWeekForYmd('2027-01-02'), 6); // Sabado
  assert.equal(getDayOfWeekForYmd('data-invalida'), -1);
  assert.equal(getDayOfWeekForYmd(''), -1);
});

test('workingDays: seed espelhado tem sabado e domingo abertos e seg a sex fechados', () => {
  assert.deepEqual([...DEFAULT_WORKING_DAYS_CONFIG.openDays], [0, 6]);
  assert.deepEqual([...DEFAULT_WORKING_DAYS_CONFIG.closedDays], [1, 2, 3, 4, 5]);
  assert.equal(isDateClosedWorkingDay(DEFAULT_WORKING_DAYS_CONFIG, '2026-12-30'), true);
  assert.equal(isDateClosedWorkingDay(DEFAULT_WORKING_DAYS_CONFIG, '2027-01-01'), true);
  assert.equal(isDateClosedWorkingDay(DEFAULT_WORKING_DAYS_CONFIG, '2027-01-02'), false);
  assert.equal(isDateClosedWorkingDay(DEFAULT_WORKING_DAYS_CONFIG, '2026-12-27'), false);
  assert.equal(isDateClosedWorkingDay(null, '2026-12-30'), false);
});

test('workingDays: parse da RPC e tolerante e completa os 7 dias', () => {
  const parsed = parseWorkingDaysConfig({
    timezone: 'America/Porto_Velho',
    days: [
      { day_of_week: 6, day_label: 'Sábado', is_open: true, open_time: '08:00', close_time: '19:00' },
      { day_of_week: 0, day_label: 'Domingo', is_open: true, open_time: '08:00', close_time: '19:00' },
      { day_of_week: 3, is_open: false, open_time: 'lixo', close_time: '19:00' },
    ],
    open_days: [0, 6],
    closed_days: [1, 2, 3, 4, 5],
  });
  assert.ok(parsed);
  assert.equal(parsed.days.length, 7);
  assert.deepEqual([...parsed.openDays], [0, 6]);
  const wednesday = findWorkingDayForDate(parsed, '2026-12-30');
  assert.equal(wednesday?.isOpen, false);
  assert.equal(wednesday?.openTime, '08:00'); // valor invalido vira fallback seguro
  assert.equal(parseWorkingDaysConfig(null), null);
  assert.equal(parseWorkingDaysConfig('texto'), null);
  assert.equal(parseWorkingDaysConfig([1, 2]), null);
});

test('workingDays: janela aberta filtra inicio e fim fora do horario', () => {
  const saturday = findWorkingDayForDate(DEFAULT_WORKING_DAYS_CONFIG, '2027-01-02');
  assert.equal(isTimeOutsideWorkingWindow(saturday, '06:30', '07:30'), false);
  assert.equal(isTimeOutsideWorkingWindow(saturday, '06:00', '07:00'), true);
  assert.equal(isTimeOutsideWorkingWindow(saturday, '23:00', '23:51'), true);
  assert.equal(isTimeOutsideWorkingWindow(saturday, '23:50'), true);
  assert.equal(isTimeOutsideWorkingWindow(null, '10:00'), false);
});

test('workingDays: payload de gravacao ordenado 0..6 e validacao de horarios', () => {
  const reversed = [...DEFAULT_WORKING_DAYS_CONFIG.days].reverse();
  const payload = buildWorkingDaysSavePayload(reversed);
  assert.deepEqual(
    payload.map((item) => item.day_of_week),
    [0, 1, 2, 3, 4, 5, 6],
  );
  assert.equal(payload[6].is_open, true);
  assert.equal(validateWorkingDaysForSave(payload.map((item) => ({
    dayOfWeek: item.day_of_week,
    dayLabel: `Dia ${item.day_of_week}`,
    isOpen: item.is_open,
    openTime: item.open_time,
    closeTime: item.close_time,
  }))), null);

  const invalidWindow = DEFAULT_WORKING_DAYS_CONFIG.days.map((day) =>
    day.dayOfWeek === 6 ? { ...day, openTime: '19:00', closeTime: '08:00' } : day,
  );
  const message = validateWorkingDaysForSave(invalidWindow);
  assert.ok(message && message.includes('Sábado'));

  const duplicated = DEFAULT_WORKING_DAYS_CONFIG.days.map((day) =>
    day.dayOfWeek === 1 ? { ...day, dayOfWeek: 0 } : day,
  );
  assert.ok(validateWorkingDaysForSave(duplicated));
});

test('workingDays: normalize do detalhado expoe isClosedDay sem quebrar legado', () => {
  const closed = normalizeDayScheduleDetailedRpc(
    {
      date: '2026-12-30',
      is_closed_day: true,
      closed_reason: CLOSED_DAY_REASON,
      slots: [],
    },
    '2026-12-30',
  );
  assert.equal(closed.isClosedDay, true);
  assert.equal(closed.closedReason, CLOSED_DAY_REASON);
  assert.equal(closed.slots.length, 0);

  const legacy = normalizeDayScheduleDetailedRpc(
    { date: '2027-01-02', slots: [] },
    '2027-01-02',
  );
  assert.equal(legacy.isClosedDay, false);
  assert.equal(legacy.closedReason, null);
});

test('workingDays contrato: migration cria tabela, RPCs, trigger e NOTIFY idempotentes', () => {
  const migration = readRepoFile(
    'supabase/migrations/20261229140000_dias_semana_atendimento_working_days.sql',
  );
  const lower = migration.toLowerCase();

  assert.match(lower, /create table if not exists public\.working_days_config/);
  assert.match(migration, /working_days_config_open_before_close/);
  assert.match(lower, /generate_series\(0, 6\)/);
  assert.match(lower, /on conflict \(day_of_week\) do nothing/);
  assert.match(lower, /enable row level security/);
  assert.match(lower, /working_days_config_select_public/);
  assert.match(lower, /create or replace function public\.get_working_days_config\(\)/);
  assert.match(lower, /create or replace function public\.admin_save_working_days_config\(p_days jsonb\)/);
  assert.match(lower, /create or replace function public\.assert_working_day_and_time\(/);
  assert.match(lower, /appointments_zz_enforce_working_day/);
  assert.match(lower, /before insert or update of appointment_date, start_time/);
  assert.match(lower, /notify pgrst, 'reload schema'/);
  assert.ok(migration.includes(CLOSED_DAY_REASON));
  assert.ok(migration.includes(CLOSED_DAY_ERROR_MESSAGE));
  assert.match(lower, /mq_slot_check/);
  assert.match(lower, /get_available_slots/);
  assert.match(lower, /get_day_schedule_slots_detailed/);
  assert.match(lower, /'working_days', v_working/);
  assert.match(lower, /working_days_config_updated/);
  assert.match(lower, /settings_team/);
});

test('workingDays contrato: servicos, handlers e telas consomem a configuracao', () => {
  const service = readRepoFile('src/services/workingDaysService.ts');
  assert.ok(service.includes("'get_working_days_config'"));
  assert.ok(service.includes("'admin_save_working_days_config'"));
  assert.ok(service.includes('p_days'));

  const clientHandler = readRepoFile('serverless/client/[action].ts');
  assert.ok(clientHandler.includes('fetchWorkingDayForAvailabilityDate'));
  assert.ok(clientHandler.includes('isClosedDay'));

  const adminHandler = readRepoFile('serverless/admin/services.ts');
  assert.ok(adminHandler.includes('fetchWorkingDayBlockMessage'));
  assert.ok(adminHandler.includes('422'));

  const hub = readRepoFile('src/components/admin/AdminSettingsHub.tsx');
  assert.ok(hub.includes("'dias_atendimento'"));
  assert.ok(hub.includes('AdminWorkingDaysPanel'));
  assert.ok(hub.includes("hasAdminPermission(user, 'settings_team')"));

  const panel = readRepoFile('src/components/admin/AdminWorkingDaysPanel.tsx');
  assert.ok(panel.includes('working-days-save'));
  assert.ok(panel.includes('working-day-toggle-'));

  const booking = readRepoFile('src/components/client/ClientBookingView.tsx');
  assert.ok(booking.includes('closed-day-panel'));
  assert.ok(booking.includes('isClosedDay'));
});
