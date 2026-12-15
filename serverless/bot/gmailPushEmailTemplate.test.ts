import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGmailPushBotEmailHtml,
  maskEmailAddress,
  resolveBotAbsoluteActionUrl,
} from './gmailPushEmailTemplate.ts';

test('buildGmailPushBotEmailHtml renders M&Q Designer brand palette and escapes HTML injection', () => {
  const html = buildGmailPushBotEmailHtml({
    botFlow: 'booking_confirmed',
    recipientName: 'Ana <script>alert(1)</script>',
    subject: 'Agendamento Confirmado #MQ-102',
    bodyText: 'Serviço: Alongamento em Gel\nData: 20/12 às 14:00',
    actionUrl: '/agendamentos',
    baseUrl: 'https://m-q-designer.vercel.app',
  });

  assert.ok(html.includes('#1C1C1C'));
  assert.ok(html.includes('#2A2A2A'));
  assert.ok(html.includes('#D4AF55'));
  assert.ok(html.includes('https://m-q-designer.vercel.app/agendamentos'));
  assert.ok(!html.includes('<script>alert(1)</script>'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
});

test('buildGmailPushBotEmailHtml includes code box when highlightCode is provided', () => {
  const html = buildGmailPushBotEmailHtml({
    botFlow: 'first_login_code',
    recipientName: 'Beatriz',
    subject: 'Código de Verificação',
    bodyText: 'Use o código para entrar com segurança.',
    highlightCode: '482910',
  });

  assert.ok(html.includes('482910'));
  assert.ok(html.includes('Código de segurança'));
});

test('resolveBotAbsoluteActionUrl rejects external/protocol-relative URLs', () => {
  assert.equal(
    resolveBotAbsoluteActionUrl('//evil.com/phish', 'https://m-q-designer.vercel.app'),
    'https://m-q-designer.vercel.app',
  );
  assert.equal(
    resolveBotAbsoluteActionUrl('https://evil.com/phish', 'https://m-q-designer.vercel.app'),
    'https://m-q-designer.vercel.app',
  );
  assert.equal(
    resolveBotAbsoluteActionUrl('/#mensagens', 'https://m-q-designer.vercel.app'),
    'https://m-q-designer.vercel.app/#mensagens',
  );
});

test('maskEmailAddress obscures local part while keeping domain readable', () => {
  assert.equal(
    maskEmailAddress('marianestudio@gmail.com'),
    'mar***@gmail.com',
  );
  assert.equal(maskEmailAddress(null), 'Não configurado');
});
