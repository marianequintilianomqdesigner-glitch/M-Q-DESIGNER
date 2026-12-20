import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatServiceDurationShort,
  normalizeShowcaseServicesFastPayload,
  resolveConveyorLayoutMode,
  stepConveyorIndex,
} from './showcaseConveyor';
import {
  isNotificationAutoResolved,
  isNotificationEffectivelyUnread,
} from '../services/notificationsService';

test('resolveConveyorLayoutMode seleciona hidden (0), static (1-2) e conveyor (3+)', () => {
  assert.equal(resolveConveyorLayoutMode(0), 'hidden');
  assert.equal(resolveConveyorLayoutMode(-2), 'hidden');
  assert.equal(resolveConveyorLayoutMode(1), 'static');
  assert.equal(resolveConveyorLayoutMode(2), 'static');
  assert.equal(resolveConveyorLayoutMode(3), 'conveyor');
  assert.equal(resolveConveyorLayoutMode(8), 'conveyor');
});

test('stepConveyorIndex navega circularmente para frente e para trás', () => {
  assert.equal(stepConveyorIndex(0, 1, 4), 1);
  assert.equal(stepConveyorIndex(3, 1, 4), 0);
  assert.equal(stepConveyorIndex(0, -1, 4), 3);
  assert.equal(stepConveyorIndex(2, -1, 4), 1);
  assert.equal(stepConveyorIndex(0, 1, 0), 0);
});

test('normalizeShowcaseServicesFastPayload normaliza array e objeto { services }, filtra inativos e mapeia imagem de capa', () => {
  const fromArray = normalizeShowcaseServicesFastPayload([
    {
      id: 'srv-1',
      name: 'Alongamento em Gel',
      price: 190,
      duration_minutes: 120,
      cover_image_url: 'https://cdn.example.com/gel.jpg',
      is_published: true,
      is_featured: true,
    },
    {
      id: 'srv-inactive',
      name: 'Serviço Oculto',
      price: 90,
      is_published: false,
    },
  ]);

  assert.equal(fromArray.length, 1);
  assert.equal(fromArray[0].id, 'srv-1');
  assert.equal(fromArray[0].name, 'Alongamento em Gel');
  assert.equal(fromArray[0].price, 190);
  assert.equal(fromArray[0].durationMinutes, 120);
  assert.equal(fromArray[0].isFeatured, true);
  assert.equal(fromArray[0].media.length, 1);
  assert.equal(fromArray[0].media[0].mediaUrl, 'https://cdn.example.com/gel.jpg');

  const fromObject = normalizeShowcaseServicesFastPayload({
    services: [
      {
        id: 'srv-2',
        name: 'Banho de Gel',
        price: 140,
        duration_minutes: 90,
        media: [
          {
            id: 'm1',
            media_url: 'https://cdn.example.com/banho.jpg',
            media_type: 'image',
            sort_order: 0,
          },
        ],
      },
    ],
  });
  assert.equal(fromObject.length, 1);
  assert.equal(fromObject[0].media[0].mediaUrl, 'https://cdn.example.com/banho.jpg');
});

test('formatServiceDurationShort formata minutos e horas corretamente', () => {
  assert.equal(formatServiceDurationShort(45), '45 min');
  assert.equal(formatServiceDurationShort(60), '1h');
  assert.equal(formatServiceDurationShort(90), '1h30');
  assert.equal(formatServiceDurationShort(120), '2h');
});

test('notificações auto-resolvidas nunca contam como não lidas efetivas', () => {
  assert.equal(
    isNotificationAutoResolved({ resolutionStatus: 'resolved' }),
    true,
  );
  assert.equal(
    isNotificationAutoResolved({ resolutionStatus: 'RESOLVED' }),
    true,
  );
  assert.equal(
    isNotificationAutoResolved({ resolutionStatus: 'open' }),
    false,
  );
  assert.equal(isNotificationAutoResolved({ resolutionStatus: null }), false);

  // Mesmo se isRead vier false em um registro legado, auto-resolvida nunca conta como não lida
  assert.equal(
    isNotificationEffectivelyUnread({
      isRead: false,
      resolutionStatus: 'resolved',
    }),
    false,
  );
  assert.equal(
    isNotificationEffectivelyUnread({
      isRead: false,
      resolutionStatus: 'open',
    }),
    true,
  );
  assert.equal(
    isNotificationEffectivelyUnread({
      isRead: true,
      resolutionStatus: 'open',
    }),
    false,
  );
});
