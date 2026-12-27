import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ALLOWED_GMAIL_PUSH_BOT_FLOWS,
  buildGmailPushBotEmailHtml,
  type GmailPushBotFlow,
} from './gmailPushEmailTemplate.ts';

const NEW_MANUAL_FLOWS: readonly GmailPushBotFlow[] = [
  'missed_deadline_queue_booked',
  'admin_manual_booking',
  'client_reactivation',
  'loyalty_point_earned',
  'loyalty_reward_unlocked',
  'review_invitation',
  'review_received',
  'inventory_low_stock',
  'monthly_goal_reached',
  'admin_invite_accepted',
  'account_anonymized',
];

const HORARIO_FINAL_FLOWS: readonly GmailPushBotFlow[] = [
  'system_backup_success',
  'system_backup_failure',
  'admin_pendency_after_service_end',
  'client_pendency_suspended_within_deadline',
  'client_pendency_deadline_expired',
  'client_pendency_deleted_by_client',
  'pendency_resolved_by_admin',
  'suspended_reschedule_confirmed',
  'suspended_cancel_confirmed',
  'client_signup_welcome',
  'pre_registered_client_created',
  'pre_registered_converted',
  'account_blocked_temporary',
  'account_blocked_indefinite',
  'account_unblocked',
  'account_banned',
  'admin_invite_created',
  'admin_invite_revoked',
];

const ALL_CATALOG_FLOWS: readonly GmailPushBotFlow[] = [
  ...NEW_MANUAL_FLOWS,
  ...HORARIO_FINAL_FLOWS,
];

describe('gmailPushEmailTemplate — catálogo horário final e moderação', () => {
  it('registers all horário-final flows in ALLOWED_GMAIL_PUSH_BOT_FLOWS', () => {
    for (const flow of HORARIO_FINAL_FLOWS) {
      assert.ok(
        ALLOWED_GMAIL_PUSH_BOT_FLOWS.includes(flow),
        `Missing flow ${flow} in ALLOWED_GMAIL_PUSH_BOT_FLOWS`,
      );
    }
  });

  it('renders every catalog flow with official logo and zero standalone ampersand', () => {
    for (const flow of ALL_CATALOG_FLOWS) {
      const html = buildGmailPushBotEmailHtml({
        botFlow: flow,
        recipientName: 'Camila <script>alert(1)</script>',
        subject: `Notificacao ${flow}`,
        bodyText: 'Linha 1 de confirmacao.\nLinha 2 de detalhes.',
        actionUrl: '/cliente/pendencias',
      });
      assert.ok(html.includes('width="56" height="56"'), `Missing official logo for ${flow}`);
      assert.ok(html.includes('max-width:520px'), `Missing compact card for ${flow}`);
      assert.ok(html.includes('#D4AF55'), `Missing brand gold for ${flow}`);
      assert.ok(!html.includes('<script>'));
      const visibleText = html
        .replace(/<[^>]+>/g, ' ')
        .replace(/&(nbsp|amp|lt|gt|quot|#39);/g, '');
      assert.equal(
        visibleText.includes(' & '),
        false,
        `Unexpected ampersand in rendered email for ${flow}`,
      );
    }
  });

  it('moderation and backup labels never promise account erasure or mention Google Drive', () => {
    for (const flow of [
      'account_blocked_temporary',
      'account_blocked_indefinite',
      'account_unblocked',
      'account_banned',
      'system_backup_success',
      'system_backup_failure',
    ] as const) {
      const html = buildGmailPushBotEmailHtml({
        botFlow: flow,
        recipientName: 'Beatriz',
        subject: 'Aviso do estúdio',
        bodyText: 'Detalhes do aviso.',
        actionUrl: '/dashboard',
      });
      const visibleText = html.replace(/<[^>]+>/g, ' ').toLowerCase();
      assert.equal(visibleText.includes('excluí'), false, flow);
      assert.equal(visibleText.includes('google drive'), false, flow);
    }
  });
});

describe('gmailPushEmailTemplate — 11 new manual flows', () => {
  it('registers all 11 new flows in ALLOWED_GMAIL_PUSH_BOT_FLOWS', () => {
    for (const flow of NEW_MANUAL_FLOWS) {
      assert.ok(
        ALLOWED_GMAIL_PUSH_BOT_FLOWS.includes(flow),
        `Missing flow ${flow} in ALLOWED_GMAIL_PUSH_BOT_FLOWS`,
      );
    }
  });

  it('renders dark/gold HTML with zero standalone ampersands and proper HTML escaping', () => {
    for (const flow of NEW_MANUAL_FLOWS) {
      const html = buildGmailPushBotEmailHtml({
        botFlow: flow,
        recipientName: 'Camila <script>alert(1)</script>',
        subject: `Notificacao ${flow}`,
        bodyText: 'Linha 1 de confirmacao.\nLinha 2 de detalhes.',
        actionUrl: '/dashboard',
      });
      assert.ok(html.includes('#141414'));
      assert.ok(html.includes('#1C1C1C'));
      assert.ok(html.includes('#332B18'));
      assert.ok(html.includes('#D4AF55'));
      assert.ok(html.includes('#F7F7F5'));
      assert.ok(!html.includes('<script>'));
      assert.ok(html.includes('&lt;script&gt;'));
      // Strip known HTML entities and confirm zero raw " & " visible text
      const visibleText = html
        .replace(/<[^>]+>/g, ' ')
        .replace(/&(nbsp|amp|lt|gt|quot|#39);/g, '');
      assert.equal(
        visibleText.includes(' & '),
        false,
        `Unexpected ampersand in rendered email for ${flow}`,
      );
    }
  });
});
