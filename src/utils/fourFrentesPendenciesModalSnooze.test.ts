import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  isPendencySnoozedNow,
  normalizePendencyRow,
  summarizeAdminPendencies,
} from './adminPendencies';
import {
  isClientPendencySnoozedNow,
  parseClientPendenciesFastPayload,
} from '../services/clientPendenciesService';

const ROOT = path.resolve(process.cwd());

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

// =============================================================================
// TESTE A — Admin: Modal Automático + Adiamento 24h + Aba Pendências
// =============================================================================

test('Teste A.1: Admin modal_items abre automaticamente para cadastrada e pré-cadastrada e mantém aba cheia ao adiar 24h', () => {
  const now = new Date('2026-12-22T17:00:00.000Z');
  const snoozedUntil24h = new Date(
    now.getTime() + 24 * 60 * 60 * 1000,
  ).toISOString();

  const registeredItem = normalizePendencyRow({
    id: 'pend-reg-1',
    pendency_type: 'unresolved_past_appointment',
    status: 'open',
    appointment_id: 'apt-reg-1',
    client_id: 'client-1',
    client_name: 'Ana Carolina',
    service_name: 'Aplicação de Fibra de Vidro Mãos',
    appointment_date: '2026-12-22',
    start_time: '14:30',
    end_time: '16:30',
    snoozed_until: null,
    is_snoozed: false,
    should_show_modal: true,
  });

  const preRegItem = normalizePendencyRow({
    id: 'pend-pre-2',
    pendency_type: 'unresolved_past_appointment',
    status: 'open',
    appointment_id: 'apt-pre-2',
    pre_client_id: 'pre-2',
    is_pre_registered: true,
    contact_channel: 'whatsapp',
    client_name: 'Beatriz Pré',
    service_name: 'Manutenção em Gel',
    appointment_date: '2026-12-22',
    start_time: '10:00',
    end_time: '11:30',
    snoozed_until: null,
    is_snoozed: false,
    should_show_modal: true,
  });

  // 1) Antes do snooze: ambas aparecem no modal e na aba
  const initialSummary = summarizeAdminPendencies([registeredItem, preRegItem], {
    nowMs: now.getTime(),
    todayIso: '2026-12-22',
    modalItemsOverride: [registeredItem, preRegItem],
    openCountOverride: 2,
    modalCountOverride: 2,
  });

  assert.equal(initialSummary.allPendencies.length, 2);
  assert.equal(initialSummary.modalItems?.length, 2);
  assert.equal(initialSummary.shouldOpenModal, true);
  assert.equal(registeredItem.isPreRegistered, false);
  assert.equal(preRegItem.isPreRegistered, true);

  // 2) Após "Resolver depois" (24h): modalItems zera, mas allPendencies mantém 100% dos itens!
  const snoozedReg = {
    ...registeredItem,
    status: 'snoozed' as const,
    snoozedUntil: snoozedUntil24h,
    isSnoozed: true,
    shouldShowModal: false,
  };
  const snoozedPre = {
    ...preRegItem,
    status: 'snoozed' as const,
    snoozedUntil: snoozedUntil24h,
    isSnoozed: true,
    shouldShowModal: false,
  };

  const snoozedSummary = summarizeAdminPendencies([snoozedReg, snoozedPre], {
    nowMs: now.getTime() + 60_000,
    todayIso: '2026-12-22',
    modalItemsOverride: [],
    openCountOverride: 2,
    modalCountOverride: 0,
  });

  assert.equal(snoozedSummary.allPendencies.length, 2);
  assert.equal(snoozedSummary.modalItems?.length, 0);
  assert.equal(snoozedSummary.shouldOpenModal, false);
  assert.equal(isPendencySnoozedNow(snoozedReg, now.getTime() + 60_000), true);

  // 3) Após passar 24 horas: snooze expira e modal volta a abrir automaticamente!
  const after24hMs = now.getTime() + 24 * 60 * 60 * 1000 + 5_000;
  const reopenedSummary = summarizeAdminPendencies(
    [
      { ...snoozedReg, shouldShowModal: true },
      { ...snoozedPre, shouldShowModal: true },
    ],
    {
      nowMs: after24hMs,
      todayIso: '2026-12-23',
    },
  );

  assert.equal(reopenedSummary.allPendencies.length, 2);
  assert.equal(reopenedSummary.modalItems?.length, 2);
  assert.equal(reopenedSummary.shouldOpenModal, true);
  assert.equal(isPendencySnoozedNow(snoozedReg, after24hMs), false);
});

test('Teste A.2: Hook Admin sempre inclui snoozed em allPendencies, possui timer periódico e aba Pendências reconhece todos os tipos', () => {
  const hookSrc = readWorkspaceFile('src/hooks/useAdminPendencies.ts');
  const serviceSrc = readWorkspaceFile('src/services/pendenciesService.ts');
  const cashViewSrc = readWorkspaceFile(
    'src/components/admin/AdminCashFlowView.tsx',
  );
  const modalSrc = readWorkspaceFile('src/components/AdminPendenciesModal.tsx');

  assert.match(hookSrc, /includeSnoozed:\s*true/);
  assert.match(hookSrc, /setInterval\(/);
  assert.match(serviceSrc, /raw\.modal_items/);
  assert.match(serviceSrc, /options\.includeSnoozed \?\? true/);
  assert.match(cashViewSrc, /isPastAppointmentPendency/);
  assert.match(cashViewSrc, /Adiada na tela por 24h/);
  assert.match(cashViewSrc, /Cadastrado/);
  assert.match(modalSrc, /Adiada na tela por 24h/);
  assert.match(
    modalSrc,
    /Pendências adiadas\. Este aviso voltará em 24 horas caso não sejam resolvidas\./,
  );
});

// =============================================================================
// TESTE B — Cliente: Modal Automático + Adiamento 24h + Aba Pendências (Zero Financeiro)
// =============================================================================

test('Teste B.1: Parser client_list_pendencies_fast respeita modal_items, snooze 24h, reabertura após 24h e zero dados financeiros', () => {
  const now = new Date('2026-12-22T17:00:00.000Z');
  const snoozedUntil24h = new Date(
    now.getTime() + 24 * 60 * 60 * 1000,
  ).toISOString();

  const activeItemRaw = {
    appointment_id: 'cli-apt-1',
    pendency_id: 'adm-pend-1',
    service_id: 'svc-1',
    service_name: 'Aplicação de Fibra de Vidro Mãos',
    appointment_date: '2026-12-22',
    start_time: '14:30',
    end_time: '16:30',
    period: 'afternoon',
    status: 'suspended',
    service_end_at: '2026-12-22T16:30:00-04:00',
    suspended_at: '2026-12-22T16:30:00-04:00',
    deadline_hours: 24,
    deadline_at: '2026-12-23T16:30:00-04:00',
    is_deadline_expired: false,
    remaining_seconds: 84_000,
    allowed_actions: ['reschedule', 'cancel'],
    status_title: 'Agendamento Suspenso',
    status_message: 'Dentro do prazo de 24h.',
    has_pending_reschedule_request: false,
    client_snoozed_until: null,
    client_snooze_count: 0,
    should_show_modal: true,
  };

  const expiredItemRaw = {
    appointment_id: 'cli-apt-2',
    pendency_id: 'adm-pend-2',
    service_id: 'svc-2',
    service_name: 'Manutenção em Gel',
    appointment_date: '2026-12-20',
    start_time: '09:00',
    end_time: '10:30',
    period: 'morning',
    status: 'suspended',
    service_end_at: '2026-12-20T10:30:00-04:00',
    suspended_at: '2026-12-20T10:30:00-04:00',
    deadline_hours: 24,
    deadline_at: '2026-12-21T10:30:00-04:00',
    is_deadline_expired: true,
    remaining_seconds: 0,
    allowed_actions: ['delete'],
    status_title: 'Prazo Encerrado',
    status_message: 'Prazo encerrado. Exclua esta pendência.',
    has_pending_reschedule_request: false,
    client_snoozed_until: null,
    client_snooze_count: 0,
    should_show_modal: true,
  };

  // 1) Antes do snooze: modal recebe ambos
  const beforeSnooze = parseClientPendenciesFastPayload(
    {
      items: [activeItemRaw, expiredItemRaw],
      modal_items: [activeItemRaw, expiredItemRaw],
      open_count: 2,
      modal_count: 2,
      deadline_hours: 24,
      server_time: now.toISOString(),
    },
    now.getTime(),
  );

  assert.equal(beforeSnooze.items.length, 2);
  assert.equal(beforeSnooze.modalItems.length, 2);
  assert.equal(beforeSnooze.modalCount, 2);
  assert.deepEqual(beforeSnooze.items[0].allowedActions, [
    'reschedule',
    'cancel',
  ]);
  assert.deepEqual(beforeSnooze.items[1].allowedActions, ['delete']);

  // 2) Após "Resolver depois": modal_items fica vazio, mas items continua completo!
  const snoozedActive = {
    ...activeItemRaw,
    client_snoozed_until: snoozedUntil24h,
    client_snooze_count: 1,
    is_snoozed: true,
    should_show_modal: false,
  };
  const snoozedExpired = {
    ...expiredItemRaw,
    client_snoozed_until: snoozedUntil24h,
    client_snooze_count: 1,
    is_snoozed: true,
    should_show_modal: false,
  };

  const duringSnooze = parseClientPendenciesFastPayload(
    {
      items: [snoozedActive, snoozedExpired],
      modal_items: [],
      open_count: 2,
      modal_count: 0,
      deadline_hours: 24,
      server_time: new Date(now.getTime() + 60_000).toISOString(),
    },
    now.getTime() + 60_000,
  );

  assert.equal(duringSnooze.items.length, 2);
  assert.equal(duringSnooze.modalItems.length, 0);
  assert.equal(duringSnooze.modalCount, 0);
  assert.equal(
    isClientPendencySnoozedNow(duringSnooze.items[0], now.getTime() + 60_000),
    true,
  );

  // 3) Após 24h: snooze expira e modal volta a receber os itens!
  const after24h = new Date(now.getTime() + 24 * 60 * 60 * 1000 + 5_000);
  const afterSnooze = parseClientPendenciesFastPayload(
    {
      items: [{ ...snoozedActive, should_show_modal: true }],
      open_count: 1,
      deadline_hours: 24,
      server_time: after24h.toISOString(),
    },
    after24h.getTime(),
  );

  assert.equal(afterSnooze.modalItems.length, 1);
  assert.equal(
    isClientPendencySnoozedNow(afterSnooze.items[0], after24h.getTime()),
    false,
  );
});

test('Teste B.2: ClientPendencyModal está montado no App.tsx, tem ZERO dados financeiros e suporta snooze 24h', () => {
  const modalSrc = readWorkspaceFile(
    'src/components/client/ClientPendencyModal.tsx',
  );
  const appSrc = readWorkspaceFile('src/App.tsx');
  const pageSrc = readWorkspaceFile('src/pages/ClientPendenciesPage.tsx');

  // Montagem na raiz do Portal do Cliente
  assert.match(appSrc, /useClientPendenciesModal/);
  assert.match(appSrc, /<ClientPendencyModal/);

  // Zero informação financeira no modal e na página da cliente
  for (const forbidden of [
    'R$',
    'formatPrice',
    'amountPending',
    'amountPaid',
    'totalPrice',
    'paymentMethod',
    'payment_status',
  ]) {
    assert.equal(
      modalSrc.includes(forbidden),
      false,
      `ClientPendencyModal não pode conter "${forbidden}"`,
    );
    assert.equal(
      pageSrc.includes(forbidden),
      false,
      `ClientPendenciesPage não pode conter "${forbidden}"`,
    );
  }

  // Botões e textos esperados
  assert.match(modalSrc, /Agendamento Suspenso/);
  assert.match(modalSrc, /Prazo Encerrado/);
  assert.match(modalSrc, /snoozeClientPendencies24h/);
  assert.match(modalSrc, /Resolver depois/);
  assert.match(
    modalSrc,
    /Você pode resolver a qualquer momento na aba Pendências\. Este lembrete voltará em 24 horas\./,
  );
  assert.match(pageSrc, /Lembrete adiado por 24h/);
  assert.match(pageSrc, /Fazer novo agendamento/);
});

// =============================================================================
// TESTE C & D — Service Worker Push PWA, Bot Não-Bloqueante e Guardrails
// =============================================================================

test('Teste C: Service Worker (src/sw.ts) roteia todos os destinos Push PWA e não há await triggerBotWorker em src/', () => {
  const swSrc = readWorkspaceFile('src/sw.ts');
  for (const route of [
    '/admin/pendencias',
    '/cliente/pendencias',
    '/admin/notificacoes',
    '/admin/equipe',
    '/cliente/historico',
    '/cliente/agendamentos',
    '/admin/agendamentos',
  ]) {
    assert.ok(
      swSrc.includes(route),
      `src/sw.ts deve tratar a rota de Push PWA "${route}"`,
    );
  }

  // Varre todos os arquivos .ts/.tsx em src/ (exceto testes) garantindo zero `await triggerBotWorker`
  const stack = [path.join(ROOT, 'src')];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (
        /\.(ts|tsx)$/.test(entry.name) &&
        !entry.name.endsWith('.test.ts')
      ) {
        const content = fs.readFileSync(full, 'utf8');
        assert.equal(
          /await\s+triggerBotWorker/.test(content),
          false,
          `Encontrado await triggerBotWorker bloqueante em ${path.relative(ROOT, full)}`,
        );
      }
    }
  }
});

test('Teste D: Limite Vercel Hobby (<= 12 rotas diretas em /api/*.ts) e zero " & " em texto visível dos modais/telas de pendências', () => {
  const apiDir = path.join(ROOT, 'api');
  const directApiFiles = fs
    .readdirSync(apiDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'));

  assert.ok(
    directApiFiles.length <= 12,
    `Limite Hobby violado: ${directApiFiles.length} rotas em /api/*.ts`,
  );

  for (const relPath of [
    'src/components/client/ClientPendencyModal.tsx',
    'src/pages/ClientPendenciesPage.tsx',
    'src/components/AdminPendenciesModal.tsx',
  ]) {
    const src = readWorkspaceFile(relPath);
    // Verifica ausência de " & " em copy visível (não confunde com &&)
    assert.equal(
      /\s&\s/.test(src),
      false,
      `Encontrado " & " em texto visível de ${relPath}`,
    );
  }
});
