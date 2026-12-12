import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyTypingSignal,
  buildTypingEntryKey,
  findActiveTypingForChat,
  formatTypingBubbleText,
  formatTypingShortLabel,
  pruneExpiredTypingEntries,
  shouldEmitTypingHeartbeat,
  TYPING_IDLE_TIMEOUT_MS,
  TYPING_THROTTLE_MS,
} from './typingIndicator';

test('applyTypingSignal registra digitação da outra parte e ignora eventos do próprio papel', () => {
  const now = 10_000;
  const ignoredSelf = applyTypingSignal(
    {},
    {
      conversationId: 'conv-1',
      clientId: 'cli-1',
      adminId: 'adm-1',
      senderRole: 'admin',
      senderName: 'Mariane',
      isTyping: true,
      sentAt: now,
    },
    'admin',
    now,
  );
  assert.deepEqual(ignoredSelf, {});

  const recorded = applyTypingSignal(
    {},
    {
      conversationId: 'conv-1',
      clientId: 'cli-1',
      adminId: 'adm-1',
      senderRole: 'client',
      senderName: 'Ana Clara',
      isTyping: true,
      sentAt: now,
    },
    'admin',
    now,
  );
  const found = findActiveTypingForChat(
    recorded,
    { conversationId: 'conv-1', expectedSenderRole: 'client' },
    now + 500,
  );
  assert.ok(found);
  assert.equal(found.senderName, 'Ana Clara');
  assert.equal(found.expiresAt, now + TYPING_IDLE_TIMEOUT_MS);
});

test('applyTypingSignal remove entrada imediatamente quando isTyping é false', () => {
  const now = 20_000;
  let state = applyTypingSignal(
    {},
    {
      conversationId: 'conv-2',
      clientId: 'cli-2',
      adminId: 'adm-1',
      senderRole: 'admin',
      senderName: 'Mariane Quintiliano',
      isTyping: true,
      sentAt: now,
    },
    'client',
    now,
  );
  assert.ok(
    findActiveTypingForChat(
      state,
      { conversationId: 'conv-2', adminId: 'adm-1', expectedSenderRole: 'admin' },
      now + 100,
    ),
  );

  state = applyTypingSignal(
    state,
    {
      conversationId: 'conv-2',
      clientId: 'cli-2',
      adminId: 'adm-1',
      senderRole: 'admin',
      senderName: 'Mariane Quintiliano',
      isTyping: false,
      sentAt: now + 300,
    },
    'client',
    now + 300,
  );
  assert.equal(
    findActiveTypingForChat(
      state,
      { conversationId: 'conv-2', adminId: 'adm-1', expectedSenderRole: 'admin' },
      now + 350,
    ),
    null,
  );
});

test('pruneExpiredTypingEntries limpa indicadores após inatividade', () => {
  const now = 50_000;
  const state = applyTypingSignal(
    {},
    {
      conversationId: 'conv-3',
      clientId: 'cli-3',
      adminId: 'adm-1',
      senderRole: 'client',
      senderName: 'Beatriz',
      isTyping: true,
      sentAt: now,
    },
    'admin',
    now,
  );

  assert.equal(
    Object.keys(pruneExpiredTypingEntries(state, now + TYPING_IDLE_TIMEOUT_MS - 1))
      .length,
    1,
  );
  assert.equal(
    Object.keys(pruneExpiredTypingEntries(state, now + TYPING_IDLE_TIMEOUT_MS + 1))
      .length,
    0,
  );
});

test('correlaciona digitação por par cliente/admin mesmo sem conversationId', () => {
  const now = 70_000;
  const key = buildTypingEntryKey({
    conversationId: null,
    clientId: 'cli-9',
    adminId: 'adm-2',
    senderRole: 'client',
  });
  assert.equal(key, 'client:pair:cli-9:adm-2');

  const state = applyTypingSignal(
    {},
    {
      conversationId: null,
      clientId: 'cli-9',
      adminId: 'adm-2',
      senderRole: 'client',
      senderName: 'Carla',
      isTyping: true,
      sentAt: now,
    },
    'admin',
    now,
  );

  const match = findActiveTypingForChat(
    state,
    { clientId: 'cli-9', adminId: 'adm-2', expectedSenderRole: 'client' },
    now + 200,
  );
  assert.ok(match);
  assert.equal(match.senderName, 'Carla');
});

test('throttle e formatação de labels de digitação funcionam corretamente', () => {
  assert.equal(shouldEmitTypingHeartbeat(1000, 1000 + TYPING_THROTTLE_MS - 1), false);
  assert.equal(shouldEmitTypingHeartbeat(1000, 1000 + TYPING_THROTTLE_MS), true);
  assert.equal(
    formatTypingBubbleText('client', 'Ana Clara'),
    'Ana Clara está digitando...',
  );
  assert.equal(
    formatTypingBubbleText('admin', 'Mariane'),
    'Mariane está digitando...',
  );
  assert.equal(formatTypingShortLabel('client'), 'Cliente digitando...');
  assert.equal(formatTypingShortLabel('admin'), 'Administrador digitando...');
});
