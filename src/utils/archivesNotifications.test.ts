import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyNotificationDetailKind,
  extractLgpdAccountDossier,
  formatManausDateTimeBR,
  formatPayloadEntries,
  getSignupNotificationBadgeMeta,
  isArchivesPathname,
  isNotificationsPathname,
  matchesNotificationCategoryOption,
  parseNotificationIdFromPath,
  resolveArchiveDateRange,
} from './archivesNotifications';

test('resolveArchiveDateRange calcula Hoje, 7 dias, 30 dias e Todos no fuso de Manaus (UTC-4)', () => {
  // 2026-12-10T01:30:00Z = 09/12/2026 21:30 em Manaus
  const instant = new Date('2026-12-10T01:30:00.000Z');
  assert.deepEqual(resolveArchiveDateRange('today', '', '', instant), {
    dateFrom: '2026-12-09',
    dateTo: '2026-12-09',
  });
  assert.deepEqual(resolveArchiveDateRange('7d', '', '', instant), {
    dateFrom: '2026-12-03',
    dateTo: '2026-12-09',
  });
  assert.deepEqual(resolveArchiveDateRange('30d', '', '', instant), {
    dateFrom: '2026-11-10',
    dateTo: '2026-12-09',
  });
  assert.deepEqual(resolveArchiveDateRange('all', '', '', instant), {
    dateFrom: null,
    dateTo: null,
  });
  assert.deepEqual(
    resolveArchiveDateRange('custom', '2026-12-01', '2026-12-05', instant),
    {
      dateFrom: '2026-12-01',
      dateTo: '2026-12-05',
    },
  );
});

test('classifyNotificationDetailKind classifica corretamente todos os 9 tipos de notificação', () => {
  assert.equal(classifyNotificationDetailKind('new_booking'), 'new_booking');
  assert.equal(classifyNotificationDetailKind('cancelled_in_time'), 'cancellation');
  assert.equal(classifyNotificationDetailKind('no_show'), 'cancellation');
  assert.equal(classifyNotificationDetailKind('rescheduled_booking'), 'reschedule');
  assert.equal(classifyNotificationDetailKind('late_reschedule_by_admin'), 'reschedule');
  assert.equal(classifyNotificationDetailKind('appointment_suspended_late'), 'late_renewal');
  assert.equal(classifyNotificationDetailKind('renewal_requested'), 'late_renewal');
  assert.equal(classifyNotificationDetailKind('payment_recorded'), 'payment_receipt');
  assert.equal(classifyNotificationDetailKind('receipt_issued'), 'payment_receipt');
  assert.equal(classifyNotificationDetailKind('inventory_low_stock'), 'inventory_low_stock');
  assert.equal(classifyNotificationDetailKind('review_received'), 'review_loyalty');
  assert.equal(classifyNotificationDetailKind('loyalty_reward_unlocked'), 'review_loyalty');
  assert.equal(classifyNotificationDetailKind('account_deleted_archived'), 'archive_lgpd');
  assert.equal(classifyNotificationDetailKind('admin_invite'), 'general');
});

test('formatPayloadEntries traduz campos para português humano e nunca vaza objetos JSON crus', () => {
  const entries = formatPayloadEntries({
    id: 'secret-uuid',
    service_name: 'Alongamento em Gel',
    price: 180,
    scheduled_date: '2026-12-09',
    start_time: '14:00:00',
    period: 'afternoon',
    status: 'completed',
    slot_released: true,
    nested_raw: { raw: 'should-not-appear' },
  });

  assert.equal(entries.some((e) => e.label === 'id'), false);
  assert.equal(entries.some((e) => e.value.includes('{')), false);
  assert.equal(
    entries.find((e) => e.label === 'Serviço')?.value,
    'Alongamento em Gel',
  );
  assert.equal(
    entries.find((e) => e.label === 'Data agendada')?.value,
    '09/12/2026',
  );
  assert.equal(entries.find((e) => e.label === 'Início')?.value, '14:00');
  assert.equal(entries.find((e) => e.label === 'Turno')?.value, 'Tarde');
  assert.equal(entries.find((e) => e.label === 'Status')?.value, 'Concluído');
  assert.equal(
    entries.find((e) => e.label === 'Vaga liberada na agenda')?.value,
    'Sim',
  );
});

test('extractLgpdAccountDossier extrai resumo estatístico e histórico anônimo legível', () => {
  const dossier = extractLgpdAccountDossier(
    {
      anonymized_label: 'Cliente Excluído #A9F21C',
      stats: {
        total_appointments: 3,
        completed: 2,
        cancelled: 1,
        no_show: 0,
        payments_count: 2,
        total_financial: 340,
      },
      appointments_history: [
        {
          booking_code: 'MQ-261120-AA11',
          service_name: 'Blindagem Natural',
          scheduled_date: '2026-11-20',
          start_time: '10:00',
          end_time: '11:00',
          status: 'completed',
          price: 120,
        },
      ],
    },
    'Cliente Excluído #A9F21C',
  );

  assert.equal(dossier.anonymizedLabel, 'Cliente Excluído #A9F21C');
  assert.equal(dossier.totalAppointments, 3);
  assert.equal(dossier.completedCount, 2);
  assert.equal(dossier.totalFinancial, 340);
  assert.equal(dossier.history.length, 1);
  assert.equal(dossier.history[0]?.dateLabel, '20/11/2026');
  assert.equal(dossier.history[0]?.statusLabel, 'Concluído');
});

test('rotas de notificações e arquivos são extraídas com precisão para cliente e admin', () => {
  assert.equal(isNotificationsPathname('/notificacoes'), true);
  assert.equal(isNotificationsPathname('/notificacoes/abc-123'), true);
  assert.equal(isNotificationsPathname('/gestao-mq-privado/notificacoes/abc-123'), true);
  assert.equal(parseNotificationIdFromPath('/notificacoes/abc-123'), 'abc-123');
  assert.equal(
    parseNotificationIdFromPath('/gestao-mq-privado/notificacoes/notif-42'),
    'notif-42',
  );
  assert.equal(parseNotificationIdFromPath('/notificacoes'), null);
  assert.equal(isArchivesPathname('/arquivos'), true);
  assert.equal(isArchivesPathname('/gestao-mq-privado/arquivos'), true);

  assert.equal(
    matchesNotificationCategoryOption(
      { category: 'payments', eventType: 'receipt_issued' },
      'payments',
      true,
    ),
    true,
  );
  assert.equal(
    matchesNotificationCategoryOption(
      { category: 'payments', eventType: 'receipt_issued' },
      'inventory',
      true,
    ),
    false,
  );
  assert.match(formatManausDateTimeBR('2026-12-10T01:30:00.000Z'), /09\/12\/2026 às 21:30/);
});

test('getSignupNotificationBadgeMeta distingue cadastro normal e link único de pré-cadastro', () => {
  const normal = getSignupNotificationBadgeMeta({
    eventType: 'client_signup_normal',
    metadata: { origin: 'normal' },
  });
  assert.equal(normal?.origin, 'normal');
  assert.equal(normal?.badgeLabel, 'Cadastro normal');
  assert.equal(normal?.autoDeletedNote, null);
  assert.equal(classifyNotificationDetailKind('client_signup_normal', 'clients'), 'client_signup');

  const preReg = getSignupNotificationBadgeMeta({
    eventType: 'pre_registration_converted_and_deleted',
    metadata: {
      origin: 'preregistration_link',
      pre_client_deleted: true,
      migrated_appointments: 2,
      pre_client_name: 'Camila',
    },
  });
  assert.equal(preReg?.origin, 'preregistration_link');
  assert.equal(preReg?.badgeLabel, 'Link único de pré-cadastro');
  assert.equal(preReg?.migratedAppointmentsCount, 2);
  assert.equal(preReg?.autoDeletedNote, 'Pré-cadastro removido automaticamente');
  assert.equal(preReg?.preClientName, 'Camila');
  assert.equal(
    matchesNotificationCategoryOption(
      { category: 'clients', eventType: 'pre_registration_converted_and_deleted' },
      'clients',
      true,
    ),
    true,
  );

  assert.equal(
    getSignupNotificationBadgeMeta({
      eventType: 'new_booking',
      metadata: {},
    }),
    null,
  );
});
