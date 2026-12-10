import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildClientPrivacyCsv,
  buildClientPrivacyJson,
  computeLoyaltyProgress,
  findNextPendingReviewAppointment,
  sanitizeOwnerBackupPayload,
  validateClientReviewInput,
  type ClientPrivacyExportPayload,
} from './loyaltyPrivacy.ts';

test('computeLoyaltyProgress fills stamps cleanly and unlocks benefit at 5 completed appointments', () => {
  const threeCompleted = [1, 2, 3].map((n) => ({
    id: `apt-${n}`,
    scheduledDate: `2026-11-0${n}`,
    serviceName: 'Banho de Gel',
    status: 'completed' as const,
  }));

  const p3 = computeLoyaltyProgress(threeCompleted);
  assert.equal(p3.currentStamps, 3);
  assert.equal(p3.remainingForNextReward, 2);
  assert.equal(p3.hasAvailableReward, false);
  assert.equal(p3.slots.filter((s) => s.filled).length, 3);

  const fiveCompleted = [1, 2, 3, 4, 5].map((n) => ({
    id: `apt-${n}`,
    scheduledDate: `2026-11-0${n}`,
    serviceName: 'Alongamento Fibra',
    status: 'completed' as const,
  }));
  const p5 = computeLoyaltyProgress(fiveCompleted);
  assert.equal(p5.currentStamps, 5);
  assert.equal(p5.remainingForNextReward, 0);
  assert.equal(p5.hasAvailableReward, true);
  assert.equal(p5.rewardsUnlocked, 1);
  assert.equal(p5.rewardVoucherCode, 'FID-MQ-005');
});

test('findNextPendingReviewAppointment skips reviewed and dismissed appointments', () => {
  const apts = [
    { id: 'a1', status: 'completed' as const, scheduledDate: '2026-12-01' },
    { id: 'a2', status: 'completed' as const, scheduledDate: '2026-12-08' },
    { id: 'a3', status: 'confirmed' as const, scheduledDate: '2026-12-10' },
  ];

  assert.equal(findNextPendingReviewAppointment(apts, [])?.id, 'a2');
  assert.equal(
    findNextPendingReviewAppointment(apts, [{ appointmentId: 'a2' }])?.id,
    'a1',
  );
  assert.equal(
    findNextPendingReviewAppointment(
      apts,
      [{ appointmentId: 'a2' }],
      new Set(['a1']),
    ),
    null,
  );
});

test('validateClientReviewInput enforces 1..5 stars and trims testimonial', () => {
  assert.equal(validateClientReviewInput({ rating: 0 }).valid, false);
  assert.equal(validateClientReviewInput({ rating: 6 }).valid, false);
  const ok = validateClientReviewInput({
    rating: 5,
    testimonial: '  Atendimento impecável!  ',
  });
  assert.equal(ok.valid, true);
  assert.equal(ok.rating, 5);
  assert.equal(ok.testimonial, 'Atendimento impecável!');
});

test('sanitizeOwnerBackupPayload strips sensitive hashes/keys recursively and client LGPD exports work cleanly', () => {
  const dirty = {
    exportedAt: '2026-12-09T18:00:00.000Z',
    profiles: [
      { id: 'u1', full_name: 'Ana', password_hash: 'secret', ip_hash: 'abc' },
    ],
    push: [{ endpoint: 'https://push', p256dh: 'key', auth: 'secret-auth' }],
  };

  const clean = sanitizeOwnerBackupPayload(dirty);
  assert.equal('password_hash' in clean.profiles[0], false);
  assert.equal('ip_hash' in clean.profiles[0], false);
  assert.equal('p256dh' in clean.push[0], false);
  assert.equal('auth' in clean.push[0], false);
  assert.equal(clean.profiles[0].full_name, 'Ana');

  const exportPayload: ClientPrivacyExportPayload = {
    exportedAt: '2026-12-09T18:00:00.000Z',
    platform: 'Mariane Quintiliano — Nail Designer',
    profile: {
      id: 'cli-1',
      fullName: 'Beatriz Alves',
      email: 'bia@exemplo.com',
      phone: '(92) 99111-2233',
      cpf: '123.456.789-00',
      role: 'client',
    },
    consents: [
      {
        id: 'c1',
        termsVersion: '1.0.0',
        termsTitle: 'Termos de Uso e Privacidade LGPD',
        consentedAt: '2026-11-01T12:00:00.000Z',
        consentGiven: true,
      },
    ],
    appointments: [
      {
        id: 'a1',
        scheduledDate: '2026-12-05',
        startTime: '10:00',
        serviceName: 'Fibra de Vidro',
        status: 'completed',
        price: 220,
        bookingCode: 'MQ-500',
      },
    ],
    receipts: [
      {
        id: 'r1',
        paidAt: '2026-12-05T12:00:00.000Z',
        serviceName: 'Fibra de Vidro',
        method: 'pix',
        amountPaid: 220,
        amountPending: 0,
      },
    ],
    reviews: [],
    loyaltySummary: {
      completedAppointments: 1,
      currentStamps: 1,
      stampsRequired: 5,
      rewardsUnlocked: 0,
    },
  };

  const json = buildClientPrivacyJson(exportPayload);
  assert.ok(json.includes('Beatriz Alves'));
  const csv = buildClientPrivacyCsv(exportPayload);
  assert.ok(csv.startsWith('\uFEFF'));
  assert.ok(csv.includes('Beatriz Alves'));
  assert.ok(csv.includes('220,00'));
});
