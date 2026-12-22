import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  APPOINTMENT_ARCHIVE_CACHE_INVALIDATION_KEYS,
  ARCHIVABLE_APPOINTMENT_STATUSES,
  isActiveAppointmentPastDue,
  isAppointmentActiveInSchedule,
  isAppointmentFinalizedForArchive,
  isArchiveEntryAllowedForDisplay,
  sortAppointmentsByScheduledDateTime,
} from './appointmentArchiveRules';
import {
  SMART_CACHE_ARCHIVE_RULE_VERSION,
  VERSION_DOMAIN_TO_CACHE_PREFIXES,
} from '../store/smartDataCache';

const ROOT = process.cwd();

function readRepoFile(relativePath: string): string {
  return fs.readFileSync(path.join(ROOT, relativePath), 'utf8');
}

// ============================================================================
// TESTE A — Regra Absoluta de Classificação (Ativo vs. Arquivado)
// ============================================================================

test('Teste A.1: somente completed e cancelamentos explícitos são arquiváveis', () => {
  const expectedArchivable = [
    'completed',
    'cancelled',
    'cancelled_by_client',
    'cancelled_by_admin',
    'cancelled_in_time',
    'cancelled_after_suspension',
    'canceled',
    'canceled_by_client',
    'canceled_by_admin',
  ];

  for (const status of expectedArchivable) {
    assert.equal(
      ARCHIVABLE_APPOINTMENT_STATUSES.has(status),
      true,
      `status ${status} deve estar em ARCHIVABLE_APPOINTMENT_STATUSES`,
    );
    assert.equal(
      isAppointmentFinalizedForArchive(status),
      true,
      `isAppointmentFinalizedForArchive(${status}) deve ser true`,
    );
    assert.equal(
      isAppointmentActiveInSchedule({ status, scheduledDate: '2026-12-20' }),
      false,
      `status finalizado ${status} não pode ficar ativo na Gestão`,
    );
  }
});

test('Teste A.2: data passada com status não finalizado permanece ATIVO em Gestão e NUNCA vai para Arquivados', () => {
  const nonFinalizedStatuses = [
    'confirmed',
    'suspended',
    'pending',
    'in_progress',
    'rescheduled',
    'missed_deadline',
    'no_show',
  ];
  const todayIso = '2026-12-22';
  const nowMinutes = 15 * 60;

  for (const status of nonFinalizedStatuses) {
    const pastAppointment = {
      status,
      scheduledDate: '2026-12-18',
      startTime: '10:00',
    };
    assert.equal(
      isAppointmentFinalizedForArchive(status),
      false,
      `${status} nunca pode ser classificado como finalizado para arquivo`,
    );
    assert.equal(
      isAppointmentActiveInSchedule(pastAppointment),
      true,
      `${status} com data passada deve permanecer em Gestão de Agendamentos`,
    );
    assert.equal(
      isActiveAppointmentPastDue(pastAppointment, todayIso, nowMinutes),
      true,
      `${status} com data passada deve receber indicador Aguardando decisão`,
    );
  }
});

test('Teste A.3: agendamento futuro confirmado fica ativo sem badge de atraso; excluído sai da Gestão', () => {
  const todayIso = '2026-12-22';
  const nowMinutes = 10 * 60;

  const futureAppointment = {
    status: 'confirmed',
    scheduledDate: '2026-12-25',
    startTime: '14:00',
  };
  assert.equal(isAppointmentActiveInSchedule(futureAppointment), true);
  assert.equal(isActiveAppointmentPastDue(futureAppointment, todayIso, nowMinutes), false);

  const deletedAppointment = {
    status: 'confirmed',
    scheduledDate: '2026-12-25',
    startTime: '14:00',
    deleted_at: '2026-12-22T09:00:00Z',
  };
  assert.equal(isAppointmentActiveInSchedule(deletedAppointment), false);

  const historyDeletedAppointment = {
    status: 'confirmed',
    scheduledDate: '2026-12-25',
    startTime: '14:00',
    history_deleted_at: '2026-12-22T09:00:00Z',
  };
  assert.equal(isAppointmentActiveInSchedule(historyDeletedAppointment), false);
});

test('Teste A.4: filtro defensivo de Arquivos rejeita qualquer agendamento não finalizado e aceita concluídos/cancelados/excluídos/convites', () => {
  assert.equal(
    isArchiveEntryAllowedForDisplay({
      sourceTable: 'appointments',
      archiveCategory: 'appointment_completed',
      originalStatus: 'completed',
    }),
    true,
  );
  assert.equal(
    isArchiveEntryAllowedForDisplay({
      sourceTable: 'appointments',
      archiveCategory: 'appointment_cancelled',
      originalStatus: 'cancelled_by_admin',
    }),
    true,
  );
  assert.equal(
    isArchiveEntryAllowedForDisplay({
      sourceTable: 'appointments',
      archiveCategory: 'appointment_deleted',
      originalStatus: 'confirmed',
    }),
    true,
  );
  assert.equal(
    isArchiveEntryAllowedForDisplay({
      sourceTable: 'admin_invites',
      archiveCategory: 'admin_invite',
      originalStatus: 'expired',
    }),
    true,
  );
  assert.equal(
    isArchiveEntryAllowedForDisplay({
      sourceTable: 'profiles',
      archiveCategory: 'client_account_deleted',
      originalStatus: null,
    }),
    true,
  );

  for (const invalidStatus of [
    'confirmed',
    'suspended',
    'pending',
    'missed_deadline',
    'rescheduled',
    'no_show',
  ]) {
    assert.equal(
      isArchiveEntryAllowedForDisplay({
        sourceTable: 'appointments',
        archiveCategory: 'appointment_cancelled',
        originalStatus: invalidStatus,
      }),
      false,
      `Arquivos nunca pode exibir agendamento com originalStatus=${invalidStatus}`,
    );
  }
});

// ============================================================================
// TESTE B — Ordenação Cronológica Exata (ASC por data e horário)
// ============================================================================

test('Teste B: sortAppointmentsByScheduledDateTime ordena cronologicamente (passados, hoje e futuros) sem mutar array original', () => {
  const input = [
    { id: 'future-pm', scheduledDate: '2026-12-26', startTime: '16:00' },
    { id: 'today-night', scheduledDate: '2026-12-22', period: 'night' },
    { id: 'past-late', scheduledDate: '2026-12-19', startTime: '18:30' },
    { id: 'today-morning', scheduledDate: '2026-12-22', startTime: '08:30' },
    { id: 'past-early', scheduledDate: '2026-12-19', startTime: '09:00' },
    { id: 'today-afternoon', scheduledDate: '2026-12-22', period: 'afternoon' },
    { id: 'future-am', scheduledDate: '2026-12-26', startTime: '10:00' },
  ];

  const snapshotBefore = input.map((item) => item.id);
  const sorted = sortAppointmentsByScheduledDateTime(input);

  assert.deepEqual(
    sorted.map((item) => item.id),
    [
      'past-early',
      'past-late',
      'today-morning',
      'today-afternoon',
      'today-night',
      'future-am',
      'future-pm',
    ],
  );
  // Verifica imutabilidade
  assert.deepEqual(
    input.map((item) => item.id),
    snapshotBefore,
  );
});

// ============================================================================
// TESTE C — Busca Global Anti-Regressão em Gestão, Arquivos, Cache e Servidor
// ============================================================================

test('Teste C: Gestão, Arquivos, Serviços, Cache e Servidor usam a regra canônica única sem arquivamento por data passada', () => {
  const adminManager = readRepoFile('src/components/admin/AdminAppointmentsManager.tsx');
  assert.match(adminManager, /appointmentArchiveRules/);
  assert.match(adminManager, /isAppointmentActiveInSchedule/);
  assert.match(adminManager, /sortAppointmentsByScheduledDateTime/);
  assert.match(adminManager, /isActiveAppointmentPastDue/);
  assert.match(adminManager, /Aguardando decisão/);
  assert.doesNotMatch(adminManager, /INACTIVE_CANCELLED_STATUSES/);

  const archivesPage = readRepoFile('src/pages/ArchivesPage.tsx');
  assert.match(archivesPage, /isArchiveEntryAllowedForDisplay/);
  assert.doesNotMatch(archivesPage, /Cancelados \/ Faltas/);

  const archivesService = readRepoFile('src/services/archivesService.ts');
  assert.match(archivesService, /isArchiveEntryAllowedForDisplay/);
  assert.match(archivesService, /isAppointmentFinalizedForArchive/);

  const retentionService = readRepoFile('src/services/studioRetentionService.ts');
  assert.match(retentionService, /appointmentArchiveRules/);
  assert.match(retentionService, /sortAppointmentsByScheduledDateTime/);

  const appointmentsService = readRepoFile('src/services/appointmentsService.ts');
  assert.match(appointmentsService, /admin_list_active_appointments_fast/);
  assert.match(appointmentsService, /sortAppointmentsByScheduledDateTime/);
  assert.match(appointmentsService, /APPOINTMENT_ARCHIVE_CACHE_INVALIDATION_KEYS/);

  const completionService = readRepoFile('src/services/appointmentCompletionService.ts');
  assert.match(completionService, /APPOINTMENT_ARCHIVE_CACHE_INVALIDATION_KEYS/);

  const pendenciesService = readRepoFile('src/services/pendenciesService.ts');
  assert.match(pendenciesService, /APPOINTMENT_ARCHIVE_CACHE_INVALIDATION_KEYS/);

  const cacheFile = readRepoFile('src/store/smartDataCache.ts');
  assert.match(cacheFile, /SMART_CACHE_ARCHIVE_RULE_VERSION/);
  assert.ok(SMART_CACHE_ARCHIVE_RULE_VERSION.includes('20261222'));
  assert.ok(VERSION_DOMAIN_TO_CACHE_PREFIXES.active_appointments);
  assert.ok(VERSION_DOMAIN_TO_CACHE_PREFIXES.archived_appointments);
  assert.ok(VERSION_DOMAIN_TO_CACHE_PREFIXES.archives);
  assert.ok(VERSION_DOMAIN_TO_CACHE_PREFIXES.agenda_grid);
  assert.ok(
    APPOINTMENT_ARCHIVE_CACHE_INVALIDATION_KEYS.includes('archived_appointments'),
  );
  assert.ok(
    APPOINTMENT_ARCHIVE_CACHE_INVALIDATION_KEYS.includes('active_appointments'),
  );

  const serverServices = readRepoFile('serverless/admin/services.ts');
  assert.match(
    serverServices,
    /\.order\('scheduled_date', \{ ascending: true \}\)/,
    'serverless/admin/services.ts deve ordenar agendamentos cronologicamente ASC',
  );
});

// ============================================================================
// TESTE D — Limite Vercel Hobby (<= 12 rotas /api/*.ts) e Zero Regressões
// ============================================================================

test('Teste D: Vercel Hobby <= 12 rotas em /api/*.ts, zero " & " nas telas alteradas e módulos anteriores intactos', () => {
  const apiDir = path.join(ROOT, 'api');
  const directApiRoutes = fs
    .readdirSync(apiDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => entry.name);

  assert.ok(
    directApiRoutes.length <= 12,
    `Vercel Hobby exige <= 12 rotas diretas em /api/*.ts (encontradas: ${directApiRoutes.length}: ${directApiRoutes.join(', ')})`,
  );

  // Zero " & " nos componentes de UI modificados
  for (const uiFile of [
    'src/components/admin/AdminAppointmentsManager.tsx',
    'src/pages/ArchivesPage.tsx',
  ]) {
    const content = readRepoFile(uiFile);
    assert.equal(
      content.includes(' & '),
      false,
      `${uiFile} não deve conter " & " em textos de interface`,
    );
  }

  // Confirmação de preservação dos módulos anteriores
  assert.ok(fs.existsSync(path.join(ROOT, 'src/components/brand/BrandBootGate.tsx')));
  assert.ok(
    fs.existsSync(
      path.join(ROOT, 'src/components/admin/AdminActivePendenciesBanner.tsx'),
    ),
  );
  const dashboardPage = readRepoFile('src/components/admin/AdminDashboardView.tsx');
  assert.match(dashboardPage, /Fila de Hoje/);
  assert.match(dashboardPage, /Notificações/);
});
