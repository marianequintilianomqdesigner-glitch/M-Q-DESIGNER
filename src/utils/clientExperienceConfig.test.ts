import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ALL_CLIENT_DASHBOARD_SECTIONS,
  DEFAULT_CLIENT_EXPERIENCE_CONFIG,
  buildClientUserDataCsv,
  computeDaysSinceIsoDate,
  formatReactivationTemplate,
  formatWelcomeTitleTemplate,
  isClientInactiveByThreshold,
  isLoyaltyVisibleInClientSettings,
  isLoyaltyVisibleOnClientDashboard,
  isManualBookingOrigin,
  moveSectionInOrder,
  normalizeClientExperienceConfig,
  normalizeDashboardSectionsOrder,
} from './clientExperienceConfig.ts';

describe('clientExperienceConfig pure logic', () => {
  it('defaults loyalty_config.is_authorized_for_clients to false and hides loyalty everywhere', () => {
    const cfg = normalizeClientExperienceConfig(null);
    assert.equal(cfg.loyalty_config.is_authorized_for_clients, false);
    assert.equal(isLoyaltyVisibleOnClientDashboard(cfg, true), false);
    assert.equal(isLoyaltyVisibleInClientSettings(cfg, true), false);
  });

  it('reveals loyalty strictly when authorized AND section toggles are enabled', () => {
    const cfg = normalizeClientExperienceConfig({
      loyalty_config: {
        is_authorized_for_clients: true,
        show_on_client_dashboard: true,
        show_in_client_settings: false,
      },
      showcase_and_dashboard_config: {
        client_dashboard: { show_loyalty_card: true },
      },
    });
    assert.equal(isLoyaltyVisibleOnClientDashboard(cfg, true), true);
    assert.equal(isLoyaltyVisibleOnClientDashboard(cfg, false), false);
    assert.equal(isLoyaltyVisibleInClientSettings(cfg, true), false);
  });

  it('clamps numeric bounds and sanitizes ampersands to "e"', () => {
    const cfg = normalizeClientExperienceConfig({
      loyalty_config: {
        target_appointments: 99,
        title: 'Unidade VIP & Luxo',
        visual_style: 'progress_bar',
      },
      retention_and_booking_config: {
        reactivation: { inactivity_days_threshold: 0 },
      },
      showcase_and_dashboard_config: {
        showcase: {
          hero_subtitle: 'Unhas & Estética',
          card_layout: 'compact_list',
        },
        media: { max_photos_per_service_display: 40 },
      },
    });

    assert.equal(cfg.loyalty_config.target_appointments, 20);
    assert.equal(cfg.loyalty_config.title, 'Unidade VIP e Luxo');
    assert.equal(cfg.loyalty_config.visual_style, 'progress_bar');
    assert.equal(
      cfg.retention_and_booking_config.reactivation.inactivity_days_threshold,
      1,
    );
    assert.equal(
      cfg.showcase_and_dashboard_config.showcase.hero_subtitle,
      'Unhas e Estética',
    );
    assert.equal(
      cfg.showcase_and_dashboard_config.showcase.card_layout,
      'compact_list',
    );
    assert.equal(
      cfg.showcase_and_dashboard_config.media.max_photos_per_service_display,
      12,
    );
  });

  it('interpolates {primeiro_nome} and {nome_cliente} cleanly', () => {
    assert.equal(
      formatWelcomeTitleTemplate('Olá, {primeiro_nome}!', 'Camila Oliveira'),
      'Olá, Camila!',
    );
    assert.equal(
      formatWelcomeTitleTemplate('Bem-vinda, {primeiro_nome}', ''),
      'Bem-vinda, Cliente',
    );
    assert.equal(
      formatReactivationTemplate(
        'Olá, {nome_cliente}! Volte logo.',
        'Ana Paula Souza',
      ),
      'Olá, Ana Paula Souza! Volte logo.',
    );
  });

  it('normalizes and reorders client dashboard sections without losing any section', () => {
    const normalized = normalizeDashboardSectionsOrder([
      'rules',
      'invalid_id',
      'rules',
      'countdown',
    ]);
    assert.deepEqual(normalized, [
      'rules',
      'countdown',
      'shortcuts',
      'loyalty',
      'reactivation',
    ]);
    assert.equal(normalized.length, ALL_CLIENT_DASHBOARD_SECTIONS.length);

    const movedUp = moveSectionInOrder(
      DEFAULT_CLIENT_EXPERIENCE_CONFIG.showcase_and_dashboard_config
        .client_dashboard.sections_order,
      'loyalty',
      'up',
    );
    assert.deepEqual(movedUp, [
      'countdown',
      'loyalty',
      'shortcuts',
      'rules',
      'reactivation',
    ]);
  });

  it('computes inactivity days against configurable threshold', () => {
    const refMs = Date.parse('2026-12-18T12:00:00Z');
    assert.equal(computeDaysSinceIsoDate('2026-11-18', refMs), 30);
    assert.deepEqual(isClientInactiveByThreshold('2026-11-18', 30, refMs), {
      inactive: true,
      daysSinceLastVisit: 30,
    });
    assert.deepEqual(isClientInactiveByThreshold('2026-11-25', 30, refMs), {
      inactive: false,
      daysSinceLastVisit: 23,
    });
    assert.deepEqual(isClientInactiveByThreshold(null, 30, refMs), {
      inactive: false,
      daysSinceLastVisit: null,
    });
  });

  it('recognizes manual booking origins accurately', () => {
    assert.equal(isManualBookingOrigin('admin_manual_booking'), true);
    assert.equal(isManualBookingOrigin('admin_manual'), true);
    assert.equal(isManualBookingOrigin('admin_for_registered'), true);
    assert.equal(isManualBookingOrigin('standard'), false);
    assert.equal(isManualBookingOrigin('missed_deadline_queue'), false);
  });

  it('generates valid UTF-8 BOM CSV for LGPD data portability export', () => {
    const csv = buildClientUserDataCsv({
      profile: { full_name: 'Maria Silva', email: 'maria@example.com' },
      appointments: [
        {
          service_name: 'Alongamento em Fibra',
          status: 'completed',
          price: 180,
          appointment_date: '2026-12-01',
        },
      ],
      reviews: [{ rating: 5, comment: 'Excelente!', created_at: '2026-12-02' }],
    });
    assert.ok(csv.startsWith('\uFEFFSecao;Campo_ou_Item;Detalhes;Data'));
    assert.ok(csv.includes('Perfil;full_name;Maria Silva'));
    assert.ok(csv.includes('Agendamentos;Alongamento em Fibra'));
    assert.ok(csv.includes('Avaliacoes;Nota 5/5;Excelente!'));
  });
});
