import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  businessSettingsRowToData,
  normalizeAppointmentDbRow,
  normalizeBusinessSettingsDbRow,
  normalizePreRegisteredClientDbRow,
  normalizeRenewalDbRow,
} from './dbMappers.ts';

describe('server/lib/dbMappers', () => {
  it('normaliza variações de colunas em appointments (late_suspended_at, appointment_date, price_snapshot)', () => {
    const row = normalizeAppointmentDbRow({
      id: 'apt-1',
      client_id: 'cli-1',
      service_id: 'svc-1',
      service_name: 'Alongamento Fibra',
      price_snapshot: '185.50',
      duration_minutes: 90,
      appointment_date: '2026-12-10',
      start_time: '19:30:00',
      end_time: '21:00:00',
      status: 'suspended',
      suspended_reason: 'Atraso superior à tolerância',
      late_suspended_at: '2026-12-10T22:50:00Z',
      booking_code: 'MQ-261210-ABCD1234',
      internal_secret_col: 'nao-deve-vazar',
    });

    assert.equal(row.scheduled_date, '2026-12-10');
    assert.equal(row.price, 185.5);
    assert.equal(row.start_time, '19:30');
    assert.equal(row.end_time, '21:00');
    assert.equal(row.period, 'night');
    assert.equal(row.suspended_at, '2026-12-10T22:50:00Z');
    assert.equal(row.cancellation_reason, 'Atraso superior à tolerância');
    assert.equal(
      Object.prototype.hasOwnProperty.call(row, 'internal_secret_col'),
      false,
    );
  });

  it('normaliza appointment_renewal_requests com aliases client_justification e admin_decision_note', () => {
    const row = normalizeRenewalDbRow({
      id: 'ren-1',
      appointment_id: 'apt-1',
      client_id: 'cli-1',
      status: 'rescheduled_late',
      client_justification: 'Trânsito intenso na avenida',
      admin_decision_note: 'Reagendado para amanhã à noite',
      created_at: '2026-12-10T20:00:00Z',
    });

    assert.equal(row.status, 'reschedule_late');
    assert.equal(row.justification, 'Trânsito intenso na avenida');
    assert.equal(row.admin_note, 'Reagendado para amanhã à noite');
  });

  it('normaliza pre_registered_clients e business_settings incluindo turno da noite', () => {
    const pre = normalizePreRegisteredClientDbRow({
      id: 'pre-1',
      pre_client_code: 'PRE-1042',
      name: 'Camila',
      phone: '5569999887766',
      user_id: null,
    });
    assert.equal(pre.pre_client_code, 'PRE-1042');
    assert.equal(pre.first_name, 'Camila');
    assert.equal(pre.claimed_user_id, null);

    const settingsRow = normalizeBusinessSettingsDbRow({
      studio_name: 'Mariane Quintiliano | Nail Designer',
      phone_whatsapp: '5569999000011',
      morning_start: '09:00:00',
      morning_end: '12:00:00',
      afternoon_start: '13:30:00',
      afternoon_end: '18:00:00',
      night_start: '19:00:00',
      night_end: '22:00:00',
      slot_interval_minutes: 30,
      late_tolerance_minutes: 15,
    });
    const data = businessSettingsRowToData(settingsRow);
    assert.equal(data.nightStart, '19:00');
    assert.equal(data.nightEnd, '22:00');
    assert.equal(data.afternoonStart, '13:30');
  });
});
