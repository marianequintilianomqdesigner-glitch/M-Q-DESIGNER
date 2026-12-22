import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { buildPreRegistrationInviteMessage } from './messaging.ts';
import {
  buildModerationNoticePresentation,
  parseModerationStatusPayload,
  parsePreregistrationPhoneRestrictionPayload,
  parseSignupIdentityRestrictionPayload,
} from './moderationNotice.ts';
import {
  formatNotificationMetadataEntries,
  isRawUuid,
  resolveNotificationDisplayMessage,
  resolveNotificationStatusLabel,
  sanitizeBlockNotificationText,
} from './notificationMetadataFormatter.ts';

const ROOT_DIR = process.cwd();

test('Teste A1 — Pré-cadastro criado exibe Pré Clientes com código legível, zero UUID, zero Pre clientid e situação correta', () => {
  const rawUuid = '4b9c8e21-835f-41f3-b9b2-61a5b9420e91';
  const notif = {
    eventType: 'pre_registration_created',
    category: 'clients',
    title: 'Novo pré-cadastro',
    message: 'Mensagem antiga com UUID ' + rawUuid,
    metadata: {
      pre_client_id: rawUuid,
      pre_client_code: 'PRE-1001',
      first_name: 'Fernanda',
      contact_channel: 'whatsapp',
      phone: '69998765432',
      deduplication_key: 'prereg:4b9c8e21',
      event_type: 'pre_registration_created',
    },
  };

  const entries = formatNotificationMetadataEntries(notif);
  const byLabel = new Map(entries.map((e) => [e.label, e.value]));

  assert.equal(byLabel.get('Situação'), 'Aguardando migração para conta oficial');
  assert.equal(byLabel.get('Pré Clientes'), 'PRE-1001');
  assert.equal(byLabel.get('Nome'), 'Fernanda');
  assert.equal(byLabel.get('Canal'), 'WhatsApp');
  assert.ok(byLabel.get('Contato')?.includes('99876-5432'));

  const serialized = JSON.stringify(entries);
  assert.equal(serialized.includes(rawUuid), false, 'Nunca deve exibir UUID cru');
  assert.equal(
    serialized.toLowerCase().includes('pre client'),
    false,
    'Nunca deve exibir Pre clientid',
  );
  assert.equal(
    serialized.includes('deduplication_key'),
    false,
    'Nunca deve exibir chaves técnicas',
  );

  const msg = resolveNotificationDisplayMessage(notif);
  assert.equal(
    msg,
    'Pré-cadastro de Fernanda criado pelo canal WhatsApp. Pré-cadastro será excluído automaticamente após conversão para conta oficial.',
  );
});

test('Teste A2 — Pré-cadastro convertido, cadastro normal e mensagem do link único com código discreto no rodapé', () => {
  const convertedNotif = {
    eventType: 'pre_registration_converted',
    category: 'clients',
    isAutoResolved: false,
    metadata: {
      pre_client_id: '11111111-2222-3333-4444-555555555555',
      pre_client_code: 'PRE-1042',
      client_name: 'Larissa Costa',
      migrated_appointments_count: 2,
    },
  };

  const convertedEntries = formatNotificationMetadataEntries(convertedNotif);
  const convMap = new Map(convertedEntries.map((e) => [e.label, e.value]));
  assert.equal(convMap.get('Situação'), 'Migrado para conta oficial');
  assert.equal(convMap.get('Pré Clientes'), 'PRE-1042');
  assert.equal(convMap.get('Cliente'), 'Larissa Costa');
  assert.equal(convMap.get('Agendamentos migrados'), '2');

  assert.equal(
    resolveNotificationStatusLabel({
      ...convertedNotif,
      isAutoResolved: true,
    }),
    'Resolvida automaticamente',
  );

  const normalEntries = formatNotificationMetadataEntries({
    eventType: 'client_signup_normal',
    metadata: {
      client_id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      client_name: 'Camila Ferreira',
      origin: 'normal',
    },
  });
  const normalMap = new Map(normalEntries.map((e) => [e.label, e.value]));
  assert.equal(normalMap.get('Situação'), 'Cadastro concluído');
  assert.equal(normalMap.get('Cliente'), 'Camila Ferreira');
  assert.equal(normalMap.get('Origem'), 'Cadastro normal');

  const inviteMsg = buildPreRegistrationInviteMessage({
    firstName: 'Fernanda',
    linkUrl: 'https://mqdesigner.app/concluir-cadastro?token=abc123',
    preClientCode: 'PRE-1001',
  });
  assert.ok(inviteMsg.includes('https://mqdesigner.app/concluir-cadastro?token=abc123'));
  assert.ok(inviteMsg.endsWith('Código de referência: PRE-1001'));
  assert.equal(inviteMsg.includes('&'), false);
});

test('Teste A3 — Bloqueio temporário, indeterminado, desbloqueio e banimento formatados em PT-BR e sem texto falso de exclusão de conta/conversas', () => {
  const tempBlockNotif = {
    eventType: 'client_account_blocked',
    category: 'security',
    message:
      'Conta bloqueada temporariamente. Sua conta e conversas foram excluídas do sistema.',
    metadata: {
      client_id: '99999999-8888-7777-6666-555555555555',
      client_name: 'Beatriz Lima',
      block_type: 'temporary',
      duration_days: 7,
      blocked_until: '2026-12-28T18:30:00-04:00',
      reason: 'Faltas recorrentes sem aviso prévio.',
      violated_clause: 'CL-04',
      cancelled_future_appointments_count: 1,
    },
  };

  const tempEntries = formatNotificationMetadataEntries(tempBlockNotif);
  const tempMap = new Map(tempEntries.map((e) => [e.label, e.value]));
  assert.equal(tempMap.get('Situação'), 'Conta bloqueada temporariamente');
  assert.equal(tempMap.get('Cliente'), 'Beatriz Lima');
  assert.equal(tempMap.get('Tipo de bloqueio'), 'Temporário (personalizado)');
  assert.equal(tempMap.get('Duração'), '7 dias');
  assert.equal(tempMap.get('Bloqueado até'), '28/12/2026 às 18:30');
  assert.equal(tempMap.get('Motivo'), 'Faltas recorrentes sem aviso prévio.');
  assert.equal(tempMap.get('Cláusula'), 'CL-04');
  assert.equal(tempMap.get('Agendamentos futuros cancelados'), '1');

  const safeMsg = sanitizeBlockNotificationText(
    tempBlockNotif.message,
    tempBlockNotif.eventType,
    tempBlockNotif.metadata,
  );
  assert.equal(
    safeMsg.toLowerCase().includes('exclu'),
    false,
    'Bloqueio nunca pode afirmar que conta ou conversas foram excluídas',
  );

  const indefEntries = formatNotificationMetadataEntries({
    eventType: 'client_account_blocked',
    metadata: {
      client_name: 'Juliana Alves',
      block_type: 'indefinite',
      reason: 'Análise administrativa pendente.',
      violated_clause: 'CL-06',
      cancelled_future_appointments_count: 0,
    },
  });
  const indefMap = new Map(indefEntries.map((e) => [e.label, e.value]));
  assert.equal(
    indefMap.get('Situação'),
    'Conta bloqueada por tempo indeterminado',
  );
  assert.equal(indefMap.get('Tipo de bloqueio'), 'Tempo indeterminado');

  const unblockEntries = formatNotificationMetadataEntries({
    eventType: 'client_account_unblocked',
    metadata: { client_name: 'Juliana Alves' },
  });
  assert.equal(unblockEntries[0]?.label, 'Situação');
  assert.equal(unblockEntries[0]?.value, 'Conta ativa e desbloqueada');

  const banEntries = formatNotificationMetadataEntries({
    eventType: 'client_account_banned',
    metadata: {
      client_name: 'Conta Teste',
      reason: 'Violação grave das regras.',
      violated_clause: 'CL-08',
    },
  });
  const banMap = new Map(banEntries.map((e) => [e.label, e.value]));
  assert.equal(banMap.get('Situação'), 'Conta banida definitivamente');
  assert.equal(banMap.get('Motivo'), 'Violação grave das regras.');
  assert.equal(banMap.get('Cláusula'), 'CL-08');
  assert.equal(isRawUuid('99999999-8888-7777-6666-555555555555'), true);
});

test('Teste B — ModerationNoticeModal (temporário, indeterminado, banido) e interceptação HTTP 403 ACCOUNT_MODERATED', () => {
  const futureIso = new Date(Date.now() + 5 * 86400_000).toISOString();
  const tempParsed = parseModerationStatusPayload({
    code: 'ACCOUNT_MODERATED',
    moderation_status: 'blocked_temporary',
    reason: 'Reincidência de faltas.',
    violated_clause: 'CL-04',
    blocked_until: futureIso,
    remaining_days: 5,
  });
  assert.ok(tempParsed);
  const tempUi = buildModerationNoticePresentation(tempParsed);
  assert.equal(tempUi.title, 'Acesso temporariamente suspenso');
  assert.ok(tempUi.periodLine?.startsWith('Período de bloqueio: 5 dias — liberação prevista em '));
  assert.equal(tempUi.buttonLabel, 'Entendi');

  const indefParsed = parseModerationStatusPayload({
    is_moderated: true,
    moderation_status: 'blocked_indefinite',
    reason: 'Revisão administrativa.',
    violated_clause: 'CL-06',
  });
  assert.ok(indefParsed);
  const indefUi = buildModerationNoticePresentation(indefParsed);
  assert.equal(indefUi.title, 'Acesso suspenso por tempo indeterminado');
  assert.equal(indefUi.periodLine, null);

  const banParsed = parseModerationStatusPayload({
    code: 'ACCOUNT_MODERATED',
    moderation_status: 'banned',
    reason: 'Conduta incompatível com as normas.',
  });
  assert.ok(banParsed);
  const banUi = buildModerationNoticePresentation(banParsed);
  assert.equal(banUi.title, 'Conta desativada permanentemente');
  assert.ok(banUi.body.toLowerCase().includes('banida permanentemente'));

  const allowedParsed = parseModerationStatusPayload({
    allowed: true,
    is_moderated: false,
    status: 'active',
  });
  assert.equal(allowedParsed, null);
});

test('Teste C — Restrições inteligentes de cadastro (cliente) e pré-cadastro WhatsApp (bloqueada com desbloqueio direto + banida com confirmação explícita)', () => {
  const blockedSignup = parseSignupIdentityRestrictionPayload({
    allowed: false,
    restriction_kind: 'blocked',
    matched_fields: ['phone'],
    respectful_message:
      'Seu telefone está vinculado a uma conta bloqueada. Fale com a administração.',
  });
  assert.equal(blockedSignup.allowed, false);
  assert.equal(blockedSignup.restrictionKind, 'blocked');
  assert.ok(blockedSignup.respectfulMessage?.includes('bloqueada'));

  const bannedSignup = parseSignupIdentityRestrictionPayload({
    allowed: false,
    restriction_kind: 'banned',
    matched_fields: ['email', 'cpf'],
    respectful_message:
      'Os dados informados pertencem a uma conta desativada permanentemente.',
  });
  assert.equal(bannedSignup.allowed, false);
  assert.equal(bannedSignup.restrictionKind, 'banned');

  const preregBlocked = parsePreregistrationPhoneRestrictionPayload({
    has_restriction: true,
    restriction_kind: 'blocked',
    client_id: 'client-123',
    client_name: 'Mariana Souza',
    block_type: 'temporary',
    remaining_days: 3,
    blocked_until: '2026-12-25T12:00:00-04:00',
    reason: 'Atraso sem aviso',
  });
  assert.equal(preregBlocked.hasRestriction, true);
  assert.equal(preregBlocked.restrictionKind, 'blocked');
  assert.equal(preregBlocked.clientId, 'client-123');
  assert.equal(preregBlocked.clientName, 'Mariana Souza');
  assert.equal(preregBlocked.blockType, 'temporary');

  const preregBanned = parsePreregistrationPhoneRestrictionPayload({
    has_restriction: true,
    restriction_kind: 'banned',
    client_id: 'client-999',
    client_name: 'Carla Mendes',
    reason: 'Descumprimento de regras',
  });
  assert.equal(preregBanned.hasRestriction, true);
  assert.equal(preregBanned.restrictionKind, 'banned');
  assert.equal(preregBanned.clientName, 'Carla Mendes');

  const controlsSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src/components/admin/PreRegistrationChannelControls.tsx'),
    'utf8',
  );
  assert.ok(
    controlsSrc.includes('O número de telefone informado está vinculado a uma conta bloqueada.'),
  );
  assert.ok(controlsSrc.includes('Desbloquear cliente agora'));
  assert.ok(
    controlsSrc.includes('Cliente desbloqueado com sucesso. Agora você já pode continuar.'),
  );
  assert.ok(
    controlsSrc.includes('O número de telefone informado está vinculado a uma conta banida.'),
  );
  assert.ok(controlsSrc.includes('Deseja realmente criar o pré-cadastro?'));
  assert.ok(controlsSrc.includes('Sim, criar pré-cadastro mesmo assim'));
});

test('Teste D — Cabeçalho superior limpo (sem saudação duplicada, nome pequeno ou cargo) com dia/horário centralizados e saudação principal preservada', () => {
  const clockSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src/components/ui/LiveServerClock.tsx'),
    'utf8',
  );
  assert.equal(clockSrc.includes('clock.greeting'), false, 'LiveServerClock não deve exibir saudação');
  assert.equal(clockSrc.includes('Proprietária'), false, 'LiveServerClock não deve exibir etiqueta de cargo');
  assert.equal(clockSrc.includes('Administradora'), false, 'LiveServerClock não deve exibir etiqueta de cargo');
  assert.equal(clockSrc.includes('getProfileLabel'), false, 'LiveServerClock não deve ter getProfileLabel');
  assert.ok(clockSrc.includes('justify-center'), 'Mobile e Desktop devem centralizar o relógio');

  const adminDashSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src/components/admin/AdminDashboardView.tsx'),
    'utf8',
  );
  assert.ok(adminDashSrc.includes('dashboardGreeting'), 'Saudação principal do Admin preservada');

  const clientDashSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src/components/client/ClientDashboardView.tsx'),
    'utf8',
  );
  assert.ok(clientDashSrc.includes('rawWelcomeTitle'), 'Saudação principal da Cliente preservada');
});

test('Teste E — Integridade Vercel Hobby (<= 12 rotas diretas em /api/*.ts) e regra zero "&" nos novos módulos', () => {
  const apiDir = path.join(ROOT_DIR, 'api');
  const directApiRoutes = fs
    .readdirSync(apiDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'));
  assert.ok(
    directApiRoutes.length <= 12,
    `Limite Vercel Hobby excedido: ${directApiRoutes.length} rotas diretas em /api/*.ts`,
  );

  const newUiFiles = [
    'src/utils/notificationMetadataFormatter.ts',
    'src/utils/moderationNotice.ts',
    'src/components/auth/ModerationNoticeModal.tsx',
    'src/components/ui/LiveServerClock.tsx',
  ];
  for (const relPath of newUiFiles) {
    const content = fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8');
    // Verifica que nenhuma string exibida ao usuário contém " & "
    assert.equal(
      /\s&\s/.test(content),
      false,
      `Encontrado " & " em texto voltado ao usuário em ${relPath}`,
    );
  }
});
