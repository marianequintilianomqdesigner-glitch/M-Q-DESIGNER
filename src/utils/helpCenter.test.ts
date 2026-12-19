import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PREVIEW_HELP_CENTER_TOPICS,
  buildPreviewHelpCenterPayload,
  buildWhatsappSupportCopyMessage,
  filterHelpCenterTopics,
  normalizeHelpCenterPayload,
} from './helpCenter';

test('preview catalog has exact 25 topics split by profile and zero ampersands', () => {
  const loginTopics = PREVIEW_HELP_CENTER_TOPICS.filter((t) => t.audience === 'login');
  const clientTopics = PREVIEW_HELP_CENTER_TOPICS.filter((t) => t.audience === 'client');
  const adminTopics = PREVIEW_HELP_CENTER_TOPICS.filter((t) => t.audience === 'admin');

  assert.equal(loginTopics.length, 6);
  assert.equal(clientTopics.length, 8);
  assert.equal(adminTopics.length, 11);

  for (const topic of PREVIEW_HELP_CENTER_TOPICS) {
    assert.ok(!topic.category.includes('&'), `Categoria contém &: ${topic.slug}`);
    assert.ok(!topic.title.includes('&'), `Título contém &: ${topic.slug}`);
    assert.ok(!topic.summary.includes('&'), `Resumo contém &: ${topic.slug}`);
    assert.ok(topic.steps.length >= 3, `Tópico sem passos: ${topic.slug}`);
    for (const step of topic.steps) {
      assert.ok(!step.title.includes('&'), `Passo título contém &: ${topic.slug}`);
      assert.ok(!step.description.includes('&'), `Passo descrição contém &: ${topic.slug}`);
    }
  }
});

test('buildPreviewHelpCenterPayload respects loyalty authorization for client scope', () => {
  const hidden = buildPreviewHelpCenterPayload('client', false);
  assert.equal(hidden.topics.length, 7);
  assert.equal(
    hidden.topics.some((t) => t.slug === 'cliente-fidelidade'),
    false,
  );

  const visible = buildPreviewHelpCenterPayload('client', true);
  assert.equal(visible.topics.length, 8);
  assert.equal(
    visible.topics.some((t) => t.slug === 'cliente-fidelidade'),
    true,
  );
});

test('filterHelpCenterTopics searches accent-insensitively across titles, summaries and steps', () => {
  const adminPayload = buildPreviewHelpCenterPayload('admin');

  const byAccentlessQuery = filterHelpCenterTopics(adminPayload.topics, {
    query: 'previsao recebimento',
  });
  assert.equal(byAccentlessQuery.length, 1);
  assert.equal(byAccentlessQuery[0].slug, 'admin-caixa-fechamento');

  const byStepContent = filterHelpCenterTopics(adminPayload.topics, {
    query: 'alergia',
  });
  assert.equal(byStepContent.length, 1);
  assert.equal(byStepContent[0].slug, 'admin-clientes-preregistro');

  const byCategory = filterHelpCenterTopics(adminPayload.topics, {
    category: 'Agenda',
  });
  assert.equal(byCategory.length, 2);
});

test('normalizeHelpCenterPayload fills contact links defaults and never returns null fields', () => {
  const normalized = normalizeHelpCenterPayload(
    {
      scope: 'client',
      topics: [
        {
          id: 't1',
          slug: 'teste',
          category: 'Agendamentos',
          title: 'Como agendar',
          summary: 'Passo a passo rápido.',
          icon_key: 'calendar-days',
          illustration_key: 'client_booking',
          steps: [
            { step_number: 2, title: 'Segundo', description: 'Desc 2', visual_key: 'client_calendar' },
            { step_number: 1, title: 'Primeiro', description: 'Desc 1', visual_key: 'client_service_pick' },
          ],
        },
      ],
      contact_links: {
        studio_name: '',
        whatsapp_official_link: null,
        instagram_official_url: undefined,
      },
    },
    'login',
  );

  assert.equal(normalized.scope, 'client');
  assert.deepEqual(normalized.categories, ['Agendamentos']);
  assert.equal(normalized.topics[0].steps[0].step_number, 1);
  assert.equal(
    normalized.contact_links.whatsapp_official_link,
    'https://wa.me/message/HAYNZGWGHWPUM1',
  );
  assert.ok(
    normalized.contact_links.instagram_official_url.includes('instagram.com/mari_naildesigner16'),
  );
});

test('buildWhatsappSupportCopyMessage produces clean Portuguese text without ampersands', () => {
  const msg = buildWhatsappSupportCopyMessage('client', 'Como escolher serviço, data e horário');
  assert.ok(msg.includes('Como escolher serviço, data e horário'));
  assert.ok(!msg.includes('&'));
});
