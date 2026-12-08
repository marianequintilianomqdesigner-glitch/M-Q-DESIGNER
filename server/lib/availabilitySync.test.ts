import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDesiredAvailabilityPeriods,
  findOutOfSyncPeriods,
} from './availabilitySync.ts';

describe('server/lib/availabilitySync', () => {
  it('gera 7 dias da semana para cada turno ativo, incluindo turno da noite', () => {
    const desired = buildDesiredAvailabilityPeriods({
      morningStart: '09:00',
      morningEnd: '12:00',
      afternoonStart: '13:00',
      afternoonEnd: '18:00',
      nightStart: '19:00',
      nightEnd: '22:00',
    });

    assert.equal(desired.morning.length, 7);
    assert.equal(desired.afternoon.length, 7);
    assert.equal(desired.night.length, 7);
    assert.equal(desired.night[0].start_time, '19:00:00');
    assert.equal(desired.night[0].end_time, '22:00:00');
    assert.equal(desired.night[6].day_of_week, 6);
  });

  it('detecta quando turno da noite foi adicionado ou alterado em business_settings', () => {
    const desired = buildDesiredAvailabilityPeriods({
      morningStart: '09:00',
      morningEnd: '12:00',
      afternoonStart: '13:00',
      afternoonEnd: '18:00',
      nightStart: '18:30',
      nightEnd: '22:00',
    });

    // Cenário 1: availability_periods não tinha nenhuma linha de noite
    const withoutNight = [...desired.morning, ...desired.afternoon];
    assert.deepEqual(findOutOfSyncPeriods(withoutNight, desired), ['night']);

    // Cenário 2: availability_periods tinha noite antiga (19:00–21:00)
    const staleNight = [
      ...desired.morning,
      ...desired.afternoon,
      ...desired.night.map((row) => ({
        ...row,
        start_time: '19:00:00',
        end_time: '21:00:00',
      })),
    ];
    assert.deepEqual(findOutOfSyncPeriods(staleNight, desired), ['night']);

    // Cenário 3: tudo sincronizado -> 0 períodos sujos
    const synced = [...desired.morning, ...desired.afternoon, ...desired.night];
    assert.deepEqual(findOutOfSyncPeriods(synced, desired), []);
  });

  it('detecta quando um turno foi desativado em business_settings', () => {
    const withNight = buildDesiredAvailabilityPeriods({
      morningStart: '09:00',
      morningEnd: '12:00',
      afternoonStart: '13:00',
      afternoonEnd: '18:00',
      nightStart: '19:00',
      nightEnd: '21:00',
    });
    const withoutNight = buildDesiredAvailabilityPeriods({
      morningStart: '09:00',
      morningEnd: '12:00',
      afternoonStart: '13:00',
      afternoonEnd: '18:00',
      nightStart: null,
      nightEnd: null,
    });

    const existing = [
      ...withNight.morning,
      ...withNight.afternoon,
      ...withNight.night,
    ];
    assert.deepEqual(findOutOfSyncPeriods(existing, withoutNight), ['night']);
  });
});
