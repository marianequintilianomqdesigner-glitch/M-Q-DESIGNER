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
      assert.ok(html.includes('#1C1C1C'));
      assert.ok(html.includes('#2A2A2A'));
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
