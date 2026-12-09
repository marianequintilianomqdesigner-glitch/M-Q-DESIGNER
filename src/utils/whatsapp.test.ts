import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAdminCancelInstagram,
  buildAdminCancelWhatsapp,
  buildAdminRescheduleInstagram,
  buildAdminRescheduleWhatsapp,
  buildCancelInTimeWhatsapp,
  buildMissedDeadlineRebookWhatsapp,
  buildNewBookingWhatsapp,
  buildPreRegisteredInstagramMessage,
  buildRescheduleWhatsapp,
  buildWhatsappUrl,
  INSTAGRAM_DIRECT_URL,
  normalizeWhatsappPhone,
  resolveInstagramDirectHref,
} from './whatsapp';

test('normalizeWhatsappPhone formata telefones brasileiros e internacionais com segurança', () => {
  assert.equal(normalizeWhatsappPhone('(69) 99999-1234'), '5569999991234');
  assert.equal(normalizeWhatsappPhone('11987654321'), '5511987654321');
  assert.equal(normalizeWhatsappPhone('+55 11 98765-4321'), '5511987654321');
  assert.equal(normalizeWhatsappPhone('12345'), '');
  assert.equal(normalizeWhatsappPhone(''), '');
});

test('buildWhatsappUrl gera URL https://wa.me/ perfeitamente codificada preservando acentos e quebras de linha', () => {
  const raw = 'Olá! Horário: 14:00\nServiço: Tranças e Nail Design — R$ 180,00';
  const url = buildWhatsappUrl('(69) 99999-1234', raw);
  assert.ok(url);
  assert.equal(url.startsWith('https://wa.me/5569999991234?text='), true);
  assert.equal(url.includes('%0A'), true, 'quebra de linha deve ser codificada como %0A');

  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get('text'), raw);
});

test('Fluxo 1 (Novo Agendamento) inclui nome, serviço, data, período, horário, valor e código', () => {
  const result = buildNewBookingWhatsapp({
    clientName: 'Camila Ferreira',
    serviceName: 'Alongamento em Gel Moldado',
    scheduledDate: '2026-12-15',
    period: 'morning',
    startTime: '09:30',
    endTime: '11:30',
    price: 180,
    bookingCode: 'MQ-261215-A1B2C3D4',
    notes: 'Formato amendoado',
    studioPhone: '(69) 99999-0000',
  });

  assert.equal(result.flow, 'new_booking');
  assert.ok(result.url);
  const decoded = new URL(result.url).searchParams.get('text') ?? '';
  assert.equal(decoded.includes('Camila Ferreira'), true);
  assert.equal(decoded.includes('Alongamento em Gel Moldado'), true);
  assert.equal(decoded.includes('15/12/2026'), true);
  assert.equal(decoded.includes('Manhã'), true);
  assert.equal(decoded.includes('09:30 às 11:30'), true);
  assert.equal(decoded.includes('180,00'), true);
  assert.equal(decoded.includes('MQ-261215-A1B2C3D4'), true);
  assert.equal(decoded.includes('Formato amendoado'), true);
});

test('Fluxo 2 (Cancelamento no Prazo) gera URL válida com dados da reserva desmarcada', () => {
  const result = buildCancelInTimeWhatsapp({
    clientName: 'Beatriz Oliveira',
    serviceName: 'Spa dos Pés e Esmaltação em Gel',
    scheduledDate: '2026-12-20',
    period: 'afternoon',
    startTime: '15:00',
    bookingCode: 'MQ-261220-BB11CC22',
    reason: 'Imprevisto familiar',
    studioPhone: '5511988887777',
  });

  assert.equal(result.flow, 'cancel_in_time');
  assert.ok(result.url);
  const decoded = new URL(result.url).searchParams.get('text') ?? '';
  assert.equal(decoded.includes('cancelamento dentro do prazo'), true);
  assert.equal(decoded.includes('Beatriz Oliveira'), true);
  assert.equal(decoded.includes('20/12/2026'), true);
  assert.equal(decoded.includes('Tarde'), true);
  assert.equal(decoded.includes('15:00'), true);
  assert.equal(decoded.includes('MQ-261220-BB11CC22'), true);
  assert.equal(decoded.includes('Imprevisto familiar'), true);
});

test('Fluxo 3 (Reagendamento no Prazo) inclui dados antigos e a nova data/horário confirmados', () => {
  const result = buildRescheduleWhatsapp({
    clientName: 'Juliana Costa',
    serviceName: 'Manicure Francesinha',
    oldDate: '2026-12-18',
    oldPeriod: 'morning',
    oldStartTime: '10:00',
    oldBookingCode: 'MQ-261218-OLD11111',
    newDate: '2026-12-19',
    newPeriod: 'night',
    newStartTime: '19:30',
    newEndTime: '20:30',
    newBookingCode: 'MQ-261219-NEW22222',
    price: 85,
    studioPhone: '(11) 99999-8888',
  });

  assert.equal(result.flow, 'reschedule');
  assert.ok(result.url);
  const decoded = new URL(result.url).searchParams.get('text') ?? '';
  assert.equal(decoded.includes('18/12/2026'), true);
  assert.equal(decoded.includes('10:00'), true);
  assert.equal(decoded.includes('MQ-261218-OLD11111'), true);
  assert.equal(decoded.includes('19/12/2026'), true);
  assert.equal(decoded.includes('Noite'), true);
  assert.equal(decoded.includes('19:30 às 20:30'), true);
  assert.equal(decoded.includes('MQ-261219-NEW22222'), true);
});

test('Fluxo 4 (Perda de Prazo e Fila) explicita perda do horário anterior e nova marcação', () => {
  const result = buildMissedDeadlineRebookWhatsapp({
    clientName: 'Fernanda Lima',
    serviceName: 'Box Braids Longas',
    lostDate: '2026-12-10',
    lostPeriod: 'afternoon',
    lostStartTime: '14:00',
    lostBookingCode: 'MQ-261210-LOST9999',
    newDate: '2026-12-14',
    newPeriod: 'morning',
    newStartTime: '09:00',
    newEndTime: '13:00',
    newBookingCode: 'MQ-261214-QUEU8888',
    price: 320,
    studioPhone: '(69) 99222-3344',
  });

  assert.equal(result.flow, 'missed_deadline_queue');
  assert.ok(result.url);
  const decoded = new URL(result.url).searchParams.get('text') ?? '';
  assert.equal(decoded.includes('perda do prazo regulamentar'), true);
  assert.equal(decoded.includes('Horário anterior perdido'), true);
  assert.equal(decoded.includes('10/12/2026'), true);
  assert.equal(decoded.includes('MQ-261210-LOST9999'), true);
  assert.equal(decoded.includes('Nova marcação confirmada pela fila'), true);
  assert.equal(decoded.includes('14/12/2026'), true);
  assert.equal(decoded.includes('MQ-261214-QUEU8888'), true);
});

test('Fluxo Instagram Direct gera mensagem limpa sem asteriscos de markdown, com link único e URL do Direct', () => {
  const link = 'https://marianequintiliano.vercel.app/concluir-cadastro?token=abc123xyz';
  const result = buildPreRegisteredInstagramMessage({
    firstName: 'Larissa Souza',
    serviceName: 'Alongamento em Gel Moldado',
    scheduledDate: '2026-12-22',
    period: 'afternoon',
    startTime: '15:30',
    price: 180,
    bookingCode: 'MQ-261222-IG001',
    lateToleranceMinutes: 15,
    registrationLink: link,
  });

  assert.equal(result.flow, 'admin_booking_pre_registered_instagram');
  assert.equal(result.channel, 'instagram');
  assert.equal(result.url, INSTAGRAM_DIRECT_URL);
  assert.equal(result.phoneDigits, '');
  assert.equal(result.message.includes('*'), false, 'mensagem do Instagram não deve conter asteriscos de markdown');
  assert.equal(result.message.includes('Olá, Larissa! ✨'), true);
  assert.equal(result.message.includes('• Serviço: Alongamento em Gel Moldado'), true);
  assert.equal(result.message.includes('• Data: 22/12/2026'), true);
  assert.equal(result.message.includes('• Período / Horário: Tarde às 15:30'), true);
  assert.equal(result.message.includes('• Valor previsto: R$ 180,00'), true);
  assert.equal(result.message.includes('• Código da reserva: #MQ-261222-IG001'), true);
  assert.equal(result.message.includes('aguardamos até 15 minutos de tolerância'), true);
  assert.equal(result.message.includes(link), true);
  assert.equal(result.message.includes('uso único e fica indisponível automaticamente'), true);
});

test('resolveInstagramDirectHref adapta deep link para Android, iOS e Desktop', () => {
  assert.equal(
    resolveInstagramDirectHref('Mozilla/5.0 (Linux; Android 14; Pixel 8)'),
    'intent://direct-inbox#Intent;package=com.instagram.android;scheme=instagram;S.browser_fallback_url=https%3A%2F%2Fwww.instagram.com%2Fdirect%2Finbox%2F;end',
  );
  assert.equal(
    resolveInstagramDirectHref('Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X)'),
    'instagram://direct-inbox',
  );
  assert.equal(
    resolveInstagramDirectHref('Mozilla/5.0 (Windows NT 10.0; Win64; x64)'),
    INSTAGRAM_DIRECT_URL,
  );
});

test('Fluxos 11 e 12 (Reagendamento Admin WhatsApp e Instagram) incluem horário antigo, novo horário e novo link único', () => {
  const link = 'https://marianequintiliano.vercel.app/concluir-cadastro?token=new-token-99';
  const wa = buildAdminRescheduleWhatsapp({
    clientName: 'Fernanda',
    clientPhone: '(69) 99876-5432',
    serviceName: 'Alongamento em Gel Moldado',
    oldDate: '2026-12-15',
    oldStartTime: '09:00',
    newDate: '2026-12-17',
    newPeriod: 'afternoon',
    newStartTime: '15:00',
    newEndTime: '17:00',
    price: 180,
    newBookingCode: 'MQ-261217-REAG99',
    lateToleranceMinutes: 15,
    registrationLink: link,
    reason: 'Solicitado pela cliente',
  });

  assert.equal(wa.flow, 'admin_reschedule_whatsapp');
  assert.ok(wa.url?.startsWith('https://wa.me/5569998765432?text='));
  assert.equal(wa.message.includes('15/12/2026 às 09:00'), true);
  assert.equal(wa.message.includes('17/12/2026'), true);
  assert.equal(wa.message.includes('15:00 às 17:00'), true);
  assert.equal(wa.message.includes(link), true);

  const ig = buildAdminRescheduleInstagram({
    clientName: 'Larissa',
    serviceName: 'Alongamento em Gel Moldado',
    oldDate: '2026-12-15',
    oldStartTime: '09:00',
    newDate: '2026-12-17',
    newPeriod: 'afternoon',
    newStartTime: '15:00',
    newEndTime: '17:00',
    price: 180,
    newBookingCode: 'MQ-261217-REAG99',
    lateToleranceMinutes: 15,
    registrationLink: link,
  });

  assert.equal(ig.flow, 'admin_reschedule_instagram');
  assert.equal(ig.channel, 'instagram');
  assert.equal(ig.message.includes('*'), false);
  assert.equal(ig.message.includes(link), true);
});

test('Fluxos 13 e 14 (Cancelamento Admin WhatsApp e Instagram) diferenciam cancelamento e falta (no_show)', () => {
  const cancelWa = buildAdminCancelWhatsapp({
    clientName: 'Camila Ferreira',
    clientPhone: '(69) 99111-2222',
    serviceName: 'Spa dos Pés',
    scheduledDate: '2026-12-20',
    startTime: '14:00',
    bookingCode: 'MQ-261220-CAN01',
    cancelType: 'cancelled_by_admin',
    reason: 'Cliente avisou imprevisto',
  });
  assert.equal(cancelWa.flow, 'admin_cancel_whatsapp');
  assert.equal(cancelWa.message.includes('*cancelamento*'), true);
  assert.equal(cancelWa.message.includes('Cliente avisou imprevisto'), true);

  const noShowIg = buildAdminCancelInstagram({
    clientName: 'Larissa',
    serviceName: 'Spa dos Pés',
    scheduledDate: '2026-12-20',
    startTime: '14:00',
    bookingCode: 'MQ-261220-NOSH1',
    cancelType: 'no_show',
  });
  assert.equal(noShowIg.flow, 'admin_cancel_instagram');
  assert.equal(noShowIg.message.includes('*'), false);
  assert.equal(noShowIg.message.includes('ausência'), true);
});

