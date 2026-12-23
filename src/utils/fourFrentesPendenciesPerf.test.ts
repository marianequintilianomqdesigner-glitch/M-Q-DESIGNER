import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  CLIENT_NAV_SLOTS,
  getSlotsForRole,
  resolveSlotForRole,
} from '../routes/slots';

const ROOT = process.cwd();

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function listFilesRecursive(dir: string, exts: readonly string[]): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      results.push(...listFilesRecursive(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

// =====================================================================
// TESTE A — Pendências do Cliente, Barra Lateral e Regras de Prazo
// =====================================================================
test('Teste A.1: Barra lateral do cliente inclui Pendências sem quebrar nenhum item existente', () => {
  const clientSlots = getSlotsForRole('client');
  const ids = clientSlots.map((s) => s.id);

  assert.ok(ids.includes('inicio'));
  assert.ok(ids.includes('agendar'));
  assert.ok(ids.includes('reservas'));
  assert.ok(ids.includes('pendencias'));
  assert.ok(ids.includes('historico'));
  assert.ok(ids.includes('pagamentos'));
  assert.ok(ids.includes('mensagens'));
  assert.ok(ids.includes('notificacoes'));
  assert.ok(ids.includes('perfil'));

  const pendenciasSlot = CLIENT_NAV_SLOTS.find((s) => s.id === 'pendencias');
  assert.ok(pendenciasSlot);
  assert.equal(pendenciasSlot.label, 'Pendências');
  assert.equal(pendenciasSlot.path, '#pendencias');
  assert.equal(resolveSlotForRole('#pendencias', 'client'), 'pendencias');
});

test('Teste A.2: ClientPendenciesPage respeita allowed_actions (Reagendar/Cancelar vs apenas Excluir) e ZERO dados financeiros', () => {
  const pageSrc = readSrc('src/pages/ClientPendenciesPage.tsx');

  // Badges e mensagens obrigatórias
  assert.ok(pageSrc.includes('Agendamento Suspenso'));
  assert.ok(pageSrc.includes('Prazo Encerrado'));
  assert.ok(pageSrc.includes('Reagendamento solicitado — aguardando confirmação'));
  assert.ok(
    pageSrc.includes('Você perdeu o prazo') &&
      pageSrc.includes('Exclua esta pendência e solicite um novo agendamento.'),
  );
  assert.ok(
    pageSrc.includes('Você não possui nenhuma pendência no momento.'),
  );

  // Controle estrito por allowedActions
  assert.ok(pageSrc.includes("item.allowedActions.includes('reschedule')"));
  assert.ok(pageSrc.includes("item.allowedActions.includes('cancel')"));
  assert.ok(pageSrc.includes("item.allowedActions.includes('delete')"));

  // Integração com RPCs reais de reagendamento, cancelamento e exclusão
  assert.ok(pageSrc.includes('fetchClientPendenciesFast'));
  assert.ok(pageSrc.includes('deleteExpiredClientPendency'));
  assert.ok(pageSrc.includes('requestClientRescheduleStrict'));
  assert.ok(pageSrc.includes('cancelClientAppointmentWithPolicy'));
  assert.ok(pageSrc.includes('fetchDayScheduleSlotsDetailed'));

  // Regra absoluta: ZERO informação financeira (preço, pagamento, recibo, R$, caixa)
  assert.equal(/formatPriceBRL|R\$|amountPending|paymentStatus|recibo/i.test(pageSrc), false);
});

test('Teste A.3: AdminPendenciesModal exibe faixa horária completa (início às fim) e badge explícito Pré-cadastrado vs Cadastrado', () => {
  const modalSrc = readSrc('src/components/AdminPendenciesModal.tsx');
  assert.ok(modalSrc.includes('Atendimento encerrado'));
  assert.ok(modalSrc.includes('resolveAppointmentTimeRange'));
  assert.ok(modalSrc.includes('Pré-cadastrado'));
  assert.ok(modalSrc.includes('Cadastrado'));
});

// =====================================================================
// TESTE B — Eliminação de Gargalos (Entrada, Boot, Skeleton e Salvamentos)
// =====================================================================
test('Teste B.1: Zero await triggerBotWorker bloqueando cliques/salvamentos em toda a pasta src/', () => {
  const srcFiles = listFilesRecursive(path.join(ROOT, 'src'), ['.ts', '.tsx']);
  const violations: string[] = [];
  for (const file of srcFiles) {
    if (file.endsWith('.test.ts')) continue;
    const content = fs.readFileSync(file, 'utf8');
    if (/\bawait\s+triggerBotWorker\b/.test(content)) {
      violations.push(path.relative(ROOT, file));
    }
  }
  assert.deepEqual(violations, []);
});

test('Teste B.2: BrandEntrySplash libera imediatamente ao ficar appReady (sem espera artificial de 920ms+) e mantém BrandBootGate intacto', () => {
  const splashSrc = readSrc('src/components/brand/BrandEntrySplash.tsx');
  const gateSrc = readSrc('src/components/brand/BrandBootGate.tsx');
  const skeletonSrc = readSrc('src/components/ui/ScreenSkeleton.tsx');

  assert.ok(splashSrc.includes('triggerImmediateExit'));
  assert.equal(splashSrc.includes('holdAtFullMs'), false);
  assert.ok(gateSrc.includes('BrandBootGate'));
  assert.equal(skeletonSrc.includes('minSkeletonTime'), false);
  assert.ok(skeletonSrc.includes('ClientPendenciesSkeleton'));
});

test('Teste B.3: App.tsx hidrata unread_notifications_count e open_pendencies_count no get_fast_boot_context sem espera fixa de 800ms', () => {
  const appSrc = readSrc('src/App.tsx');
  assert.ok(appSrc.includes('get_fast_boot_context'));
  assert.ok(appSrc.includes('unread_notifications_count'));
  assert.ok(appSrc.includes('open_pendencies_count'));
  assert.ok(appSrc.includes('BOOT_UNREAD_NOTIFICATIONS_COUNT_KEY'));
  assert.ok(appSrc.includes('BOOT_OPEN_PENDENCIES_COUNT_KEY'));
  assert.equal(appSrc.includes('}, 800);'), false);
  assert.ok(appSrc.includes('requestIdleCallback'));
});

test('Teste B.4: Salvamentos não bloqueiam esperando await loadData() nem chamam auth.getUser() redundante', () => {
  const agendaSrc = readSrc('src/components/admin/AdminAppointmentsManager.tsx');
  const retentionSrc = readSrc('src/services/studioRetentionService.ts');
  const adminPortalSrc = readSrc('src/components/admin/AdminPortalApp.tsx');

  assert.equal(/\bawait\s+loadData\(\)/.test(agendaSrc), false);
  assert.equal(retentionSrc.includes('client.auth.getUser()'), false);
  assert.equal(adminPortalSrc.includes('client.auth.getUser()'), false);
});

// =====================================================================
// TESTE C — Service Worker Push PWA e Disparo Não-Bloqueante do Robô
// =====================================================================
test('Teste C.1: Service Worker (src/sw.ts) e listeners do App roteiam todas as rotas de Push PWA', () => {
  const swSrc = readSrc('src/sw.ts');
  const appSrc = readSrc('src/App.tsx');
  const adminPortalSrc = readSrc('src/components/admin/AdminPortalApp.tsx');

  for (const route of [
    '/cliente/pendencias',
    '/admin/pendencias',
    '/admin/notificacoes',
    '/admin/equipe',
    '/cliente/historico',
    '/cliente/agendamentos',
    '/admin/agendamentos',
  ]) {
    assert.ok(swSrc.includes(route), `src/sw.ts deve suportar rota ${route}`);
    assert.ok(appSrc.includes(route), `src/App.tsx deve suportar rota ${route}`);
  }

  assert.ok(adminPortalSrc.includes('/admin/pendencias'));
  assert.ok(adminPortalSrc.includes('/admin/equipe'));
  assert.ok(adminPortalSrc.includes('/admin/agendamentos'));
});

test('Teste C.2: botService.ts e gmailPushBotService.ts mantêm throttle de 1500ms e keepalive: true sem bloquear UI', () => {
  const botServiceSrc = readSrc('src/services/botService.ts');
  const gmailBotSrc = readSrc('src/services/gmailPushBotService.ts');

  assert.ok(botServiceSrc.includes('export function triggerBotWorker'));
  assert.ok(gmailBotSrc.includes('1500'));
  assert.ok(gmailBotSrc.includes('keepalive: true'));
});

// =====================================================================
// TESTE D — Integridade Geral, Limite Vercel Hobby e Padrão Linguístico
// =====================================================================
test('Teste D.1: Limite Vercel Hobby (<= 12 rotas diretas em /api/*.ts) preservado', () => {
  const apiDir = path.join(ROOT, 'api');
  const directApiRoutes = fs
    .readdirSync(apiDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => entry.name);

  assert.ok(
    directApiRoutes.length <= 12,
    `Esperado <= 12 rotas diretas em /api/*.ts, encontrado ${directApiRoutes.length}: ${directApiRoutes.join(', ')}`,
  );
});

test('Teste D.2: Zero ocorrência do caractere " & " em textos de interface novos ou modificados', () => {
  const filesToAudit = [
    'src/pages/ClientPendenciesPage.tsx',
    'src/services/clientPendenciesService.ts',
    'src/hooks/useClientPendenciesCount.ts',
    'src/services/botService.ts',
  ];
  for (const rel of filesToAudit) {
    const content = readSrc(rel);
    assert.equal(
      content.includes(' & '),
      false,
      `Arquivo ${rel} não deve conter " & " na interface`,
    );
  }
});
