import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  AUTO_CLEANUP_BLOCKS_NOTICE,
  EXPIRED_BLOCK_ERROR_MESSAGE,
  filterActiveScheduleBlocks,
  getStudioTodayYmd,
  isScheduleBlockDraftInPast,
  isScheduleBlockExpired,
  isTemporaryClientBlockExpired,
  resolveEffectiveClientAccountStatus,
  SCHEDULE_BLOCK_CACHE_INVALIDATION_KEYS,
  STUDIO_TIMEZONE_DEFAULT,
} from './scheduleBlockRules.ts';

const ROOT = process.cwd();

function readProjectFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

// ======================================================================
// TESTE A — Regras puras de expiração de bloqueios de agenda e CRM
// ======================================================================
test('Teste A.1: bloqueio de data única encerrada (2026-12-23 com hoje = 2026-12-24) é expirado e filtrado', () => {
  const today = '2026-12-24';
  const expiredSingle = {
    id: 'blk-past-single',
    block_date: '2026-12-23',
    start_date: '2026-12-23',
    end_date: '2026-12-23',
  };
  assert.equal(isScheduleBlockExpired(expiredSingle, today), true);
  assert.deepEqual(filterActiveScheduleBlocks([expiredSingle], today), []);
});

test('Teste A.2: bloqueio de intervalo totalmente encerrado (2026-12-20 a 2026-12-23) é expirado', () => {
  const today = '2026-12-24';
  const expiredRange = {
    id: 'blk-past-range',
    start_date: '2026-12-20',
    end_date: '2026-12-23',
  };
  const expiredRangeCamel = {
    id: 'blk-past-range-camel',
    startDate: '2026-12-20',
    endDate: '2026-12-23',
  };
  assert.equal(isScheduleBlockExpired(expiredRange, today), true);
  assert.equal(isScheduleBlockExpired(expiredRangeCamel, today), true);
  assert.deepEqual(
    filterActiveScheduleBlocks([expiredRange, expiredRangeCamel], today),
    [],
  );
});

test('Teste A.3: bloqueio de intervalo ainda em curso (2026-12-23 a 2026-12-26 com hoje = 2026-12-24) permanece ATIVO', () => {
  const today = '2026-12-24';
  const ongoingRange = {
    id: 'blk-ongoing',
    start_date: '2026-12-23',
    end_date: '2026-12-26',
  };
  assert.equal(isScheduleBlockExpired(ongoingRange, today), false);
  const filtered = filterActiveScheduleBlocks([ongoingRange], today);
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0]?.id, 'blk-ongoing');
});

test('Teste A.4: bloqueios de HOJE (2026-12-24) e AMANHÃ (2026-12-25) permanecem ATIVOS', () => {
  const today = '2026-12-24';
  const todayBlock = {
    id: 'blk-today',
    startDate: '2026-12-24',
    endDate: '2026-12-24',
  };
  const tomorrowBlock = {
    id: 'blk-tomorrow',
    block_date: '2026-12-25',
  };
  assert.equal(isScheduleBlockExpired(todayBlock, today), false);
  assert.equal(isScheduleBlockExpired(tomorrowBlock, today), false);
  const filtered = filterActiveScheduleBlocks([todayBlock, tomorrowBlock], today);
  assert.equal(filtered.length, 2);
});

test('Teste A.5: bloqueio recorrente (is_recurring = true, sem block_date) permanece ATIVO', () => {
  const today = '2026-12-24';
  const recurringSnake = {
    id: 'blk-rec-snake',
    is_recurring: true,
    block_date: null,
  };
  const recurringCamel = {
    id: 'blk-rec-camel',
    isRecurring: true,
    startDate: '2025-01-01',
    endDate: '2025-01-01',
  };
  assert.equal(isScheduleBlockExpired(recurringSnake, today), false);
  assert.equal(isScheduleBlockExpired(recurringCamel, today), false);
  const filtered = filterActiveScheduleBlocks(
    [recurringSnake, recurringCamel],
    today,
  );
  assert.equal(filtered.length, 2);
});

test('Teste A.6: getStudioTodayYmd respeita fuso local America/Porto_Velho (nunca UTC) e serverToday', () => {
  assert.equal(STUDIO_TIMEZONE_DEFAULT, 'America/Porto_Velho');
  assert.equal(getStudioTodayYmd('2026-12-24'), '2026-12-24');

  // 2026-12-25T02:30:00Z = 2026-12-24 22:30 em America/Porto_Velho (UTC-4)
  const lateNightUtc = new Date('2026-12-25T02:30:00.000Z');
  assert.equal(
    getStudioTodayYmd(null, 'America/Porto_Velho', lateNightUtc),
    '2026-12-24',
  );
});

test('Teste A.7: bloqueio temporário de conta vencido é tratado visualmente como cliente ativa + flag de revalidação', () => {
  const nowMs = new Date('2026-12-24T12:00:00.000Z').getTime();

  // Bloqueio temporário já vencido
  assert.equal(
    isTemporaryClientBlockExpired(
      'blocked_temporary',
      '2026-12-24T11:59:59.000Z',
      nowMs,
    ),
    true,
  );
  const resolvedExpired = resolveEffectiveClientAccountStatus(
    'blocked_temporary',
    '2026-12-24T11:59:59.000Z',
    nowMs,
  );
  assert.deepEqual(resolvedExpired, {
    status: 'active',
    isExpiredTemporaryBlock: true,
  });

  // Bloqueio temporário ainda vigente (futuro)
  const resolvedActiveTemp = resolveEffectiveClientAccountStatus(
    'blocked_temporary',
    '2026-12-26T18:00:00.000Z',
    nowMs,
  );
  assert.deepEqual(resolvedActiveTemp, {
    status: 'blocked_temporary',
    isExpiredTemporaryBlock: false,
  });

  // Bloqueio indeterminado (sem blocked_until) permanece bloqueado
  const resolvedIndefinite = resolveEffectiveClientAccountStatus(
    'blocked_indefinite',
    null,
    nowMs,
  );
  assert.deepEqual(resolvedIndefinite, {
    status: 'blocked_indefinite',
    isExpiredTemporaryBlock: false,
  });
});

test('Teste A.8: validação de rascunho de novo bloqueio impede data final anterior ao dia atual do estúdio', () => {
  assert.equal(isScheduleBlockDraftInPast('2026-12-23', '2026-12-23', '2026-12-24'), true);
  assert.equal(isScheduleBlockDraftInPast('2026-12-20', '2026-12-23', '2026-12-24'), true);
  assert.equal(isScheduleBlockDraftInPast('2026-12-24', '2026-12-24', '2026-12-24'), false);
  assert.equal(isScheduleBlockDraftInPast('2026-12-24', '2026-12-26', '2026-12-24'), false);
});

// ======================================================================
// TESTE B — Integração com RPC admin_list_schedule_blocks_fast, invalidação
// de cache, min={studioTodayYmd}, Toast e ausência de toISOString().slice(0,10)
// ======================================================================
test('Teste B.1: serviços usam admin_list_schedule_blocks_fast e invalidam cache quando deleted_expired_count > 0', () => {
  const appointmentsService = readProjectFile('src/services/appointmentsService.ts');
  const engineService = readProjectFile('src/services/schedulingEngineService.ts');
  const backendAdmin = readProjectFile('serverless/admin/services.ts');

  assert.match(appointmentsService, /admin_list_schedule_blocks_fast/);
  assert.match(appointmentsService, /deletedExpiredCount\s*>\s*0/);
  assert.match(appointmentsService, /SCHEDULE_BLOCK_CACHE_INVALIDATION_KEYS/);

  assert.match(engineService, /admin_list_schedule_blocks_fast/);
  assert.match(engineService, /deletedCount\s*>\s*0/);
  assert.match(engineService, /SCHEDULE_BLOCK_CACHE_INVALIDATION_KEYS/);

  assert.match(backendAdmin, /cleanup_expired_schedule_blocks/);
  assert.match(backendAdmin, /isScheduleBlockDraftInPast/);
  assert.match(backendAdmin, /errCode === '22023'/);

  for (const key of ['schedule_blocks', 'agenda_grid', 'day_slots', 'appointments']) {
    assert.ok(
      (SCHEDULE_BLOCK_CACHE_INVALIDATION_KEYS as readonly string[]).includes(key),
      `Chave obrigatória ausente em SCHEDULE_BLOCK_CACHE_INVALIDATION_KEYS: ${key}`,
    );
  }
});

test('Teste B.2: AdminQuickBlockModal aplica min={studioTodayYmd}, valida data passada com Toast e exibe nota automática', () => {
  const modalSource = readProjectFile('src/components/admin/AdminQuickBlockModal.tsx');

  assert.match(modalSource, /fetchAdminScheduleBlocksFast/);
  assert.match(modalSource, /min=\{studioTodayYmd\}/);
  assert.match(modalSource, /isScheduleBlockDraftInPast/);
  assert.match(modalSource, /toast\.error\(EXPIRED_BLOCK_ERROR_MESSAGE\)/);
  assert.match(modalSource, /AUTO_CLEANUP_BLOCKS_NOTICE/);
  assert.equal(
    EXPIRED_BLOCK_ERROR_MESSAGE,
    'Não é possível bloquear uma data que já foi encerrada.',
  );
  assert.equal(
    AUTO_CLEANUP_BLOCKS_NOTICE,
    'Bloqueios com data encerrada são excluídos automaticamente pelo sistema.',
  );

  // Nunca usar toISOString().slice(0, 10) no código executável para data local do estúdio
  const stripComments = (src: string) =>
    src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const rulesSource = stripComments(readProjectFile('src/utils/scheduleBlockRules.ts'));
  assert.doesNotMatch(rulesSource, /toISOString\(\)\.slice\(0,\s*10\)/);
  assert.doesNotMatch(stripComments(modalSource), /toISOString\(\)\.slice\(0,\s*10\)/);
});

test('Teste B.3: AdminCrmView trata bloqueio temporário vencido como ativo e revalida silenciosamente', () => {
  const crmSource = readProjectFile('src/components/admin/AdminCrmView.tsx');
  assert.match(crmSource, /resolveEffectiveClientAccountStatus/);
  assert.match(crmSource, /isExpiredTemporaryBlock/);
  assert.match(crmSource, /invalidateSmartCache\(\['admin:crm', 'finance:crm'\]/);
});

// ======================================================================
// TESTE C — Limite Vercel Hobby (<= 12 rotas /api/*.ts) e ZERO " & " na UI
// ======================================================================
test('Teste C.1: mantém <= 12 rotas diretas em /api/*.ts (plano Hobby Vercel)', () => {
  const apiDir = path.join(ROOT, 'api');
  const directApiRoutes = fs
    .readdirSync(apiDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => entry.name);

  assert.ok(
    directApiRoutes.length <= 12,
    `Limite Vercel Hobby excedido: ${directApiRoutes.length} rotas em /api/*.ts (${directApiRoutes.join(', ')})`,
  );
});

test('Teste C.2: ZERO "&" em textos visíveis nos arquivos criados/modificados', () => {
  assert.doesNotMatch(AUTO_CLEANUP_BLOCKS_NOTICE, /&/);
  assert.doesNotMatch(EXPIRED_BLOCK_ERROR_MESSAGE, /&/);

  const modalSource = readProjectFile('src/components/admin/AdminQuickBlockModal.tsx');
  const calendarSource = readProjectFile('src/components/admin/AdminBookingCalendarPanel.tsx');
  assert.doesNotMatch(modalSource, />\s*[^<]*\s&\s[^<]*</);
  assert.doesNotMatch(calendarSource, />\s*[^<]*\s&\s[^<]*</);
});
