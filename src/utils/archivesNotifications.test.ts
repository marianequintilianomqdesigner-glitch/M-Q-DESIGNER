import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ADMIN_NOTIFICATION_CATEGORIES,
  classifyNotificationDetailKind,
  getClientSignupNotificationBadge,
  getNotificationCategoryLabel,
} from './archivesNotifications.ts';

describe('getClientSignupNotificationBadge & signup classification', () => {
  it('classifies normal client signups distinctly from pre-registration link conversions', () => {
    assert.equal(
      classifyNotificationDetailKind('client_signup_normal', 'clients'),
      'client_signup_normal',
    );
    assert.equal(
      classifyNotificationDetailKind('preregistration_converted', 'clients'),
      'preregistration',
    );
    assert.equal(
      getNotificationCategoryLabel('clients', 'client_signup_normal'),
      'Novo Cadastro',
    );
    assert.equal(
      getNotificationCategoryLabel('clients', 'preregistration_converted'),
      'Link Único de Pré-Cadastro',
    );
  });

  it('returns differentiated badge and title for normal signup', () => {
    const result = getClientSignupNotificationBadge({
      eventType: 'client_signup_normal',
      title: 'Novo cadastro de cliente',
      message: 'Ana Paula se cadastrou na plataforma.',
      metadata: { origin: 'normal' },
    });

    assert.ok(result);
    assert.equal(result.origin, 'normal');
    assert.equal(result.badgeLabel, 'Cadastro normal');
    assert.equal(result.displayTitle, 'Novo cadastro de cliente');
    assert.ok(!result.badgeLabel.includes('&'));
  });

  it('returns highlighted badge and auto-deletion notice for pre-registration unique link signup', () => {
    const result = getClientSignupNotificationBadge({
      eventType: 'preregistration_link_converted',
      title: '',
      message: 'Bruna Lima converteu o pré-cadastro.',
      metadata: {
        origin: 'preregistration_link',
        pre_client_name: 'Bruna Lima',
        migrated_appointments_count: 2,
      },
    });

    assert.ok(result);
    assert.equal(result.origin, 'preregistration_link');
    assert.equal(result.badgeLabel, 'Link único de pré-cadastro');
    assert.equal(result.displayTitle, 'Cadastro concluído via link único');
    assert.match(result.displayMessage, /2 agendamentos migrados/i);
    assert.match(result.displayMessage, /excluído automaticamente/i);
    assert.ok(!result.displayMessage.includes('&'));
  });

  it('returns null for unrelated notification events', () => {
    const result = getClientSignupNotificationBadge({
      eventType: 'new_booking',
      title: 'Novo agendamento',
      message: 'Reserva confirmada.',
      metadata: { booking_code: 'MQ-123' },
    });
    assert.equal(result, null);
  });

  it('keeps zero ampersands across admin notification category labels', () => {
    for (const cat of ADMIN_NOTIFICATION_CATEGORIES) {
      assert.equal(
        cat.label.includes('&'),
        false,
        `Unexpected "&" in category label: ${cat.label}`,
      );
    }
  });
});
