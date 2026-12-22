import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  clearPrivateBrowserSessionState,
  hasPersistedSessionHint,
  isAuthBootPending,
  resolveAppBootScreen,
  resolveHydrationConcurrencyAction,
} from './authBootGate';
import {
  clearAuthSessionHint,
  MQ_AUTH_SESSION_HINT_KEY,
  readSyncAuthSessionHint,
  writeAuthSessionHint,
  type AuthSessionHintStorage,
} from './authBootHint';
import {
  evaluateLocalAppointmentPolicy,
  formatDeadlineHoursLabel,
  formatToleranceMinutesLabel,
  isAppointmentMissedTimeClientView,
  normalizeAppointmentPolicyEvaluation,
  normalizeStudioSchedulePolicies,
  type StudioSchedulePolicies,
} from './studioPolicies';
import {
  buildActivePendenciesBannerData,
  normalizePendencyRow,
  summarizeAdminPendencies,
} from './adminPendencies';

const ROOT = process.cwd();

function readProjectFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function createMemoryStorage(
  initial: Record<string, string> = {},
): AuthSessionHintStorage {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    getItem(key: string) {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    },
  };
}

// ============================================================================
// TESTE A — ZERO FLASH DESLOGADO (5 CENÁRIOS + CONTRATO DE CÓDIGO)
// ============================================================================

test('TESTE A.1: Frame 0 com token Supabase ou mq_auth_session_hint bloqueia vitrine pública (ZERO flash)', () => {
  const localWithSbToken = createMemoryStorage({
    'sb-demo-auth-token': JSON.stringify({
      access_token: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.valid_token',
      refresh_token: 'refresh_token_123456',
    }),
  });
  const syncHint = readSyncAuthSessionHint(localWithSbToken, createMemoryStorage());
  assert.equal(syncHint.hasSession, true);
  assert.equal(syncHint.source, 'supabase_token');
  assert.equal(hasPersistedSessionHint(localWithSbToken, createMemoryStorage()), true);

  assert.equal(isAuthBootPending('booting'), true);
  assert.equal(isAuthBootPending('checking'), true);
  assert.equal(
    resolveAppBootScreen({
      authBootStatus: 'booting',
      role: null,
      hasUser: false,
    }),
    'boot_gate',
  );

  // Também funciona quando somente mq_auth_session_hint está presente
  const localWithHintOnly = createMemoryStorage();
  writeAuthSessionHint(
    { hasSession: true, role: 'owner', fullName: 'Mariane Quintiliano' },
    localWithHintOnly,
  );
  const parsedHint = readSyncAuthSessionHint(localWithHintOnly, createMemoryStorage());
  assert.equal(parsedHint.hasSession, true);
  assert.equal(parsedHint.role, 'owner');
  assert.equal(parsedHint.source, 'session_hint');
});

test('TESTE A.2: Concorrência getSession() + INITIAL_SESSION retorna skip_in_flight e NÃO rebaixa para unauthenticated', () => {
  const sessionKey = 'user-123:token-abc';
  assert.equal(
    resolveHydrationConcurrencyAction({
      sessionKey,
      inFlightSessionKey: sessionKey,
      lastHydratedSessionKey: null,
    }),
    'skip_in_flight',
  );

  assert.equal(
    resolveHydrationConcurrencyAction({
      sessionKey,
      inFlightSessionKey: null,
      lastHydratedSessionKey: sessionKey,
    }),
    'already_hydrated',
  );

  assert.equal(
    resolveHydrationConcurrencyAction({
      sessionKey: 'user-123:token-xyz',
      inFlightSessionKey: null,
      lastHydratedSessionKey: sessionKey,
    }),
    'hydrate',
  );

  // Confirma no código-fonte de src/App.tsx que o early return não derruba authBootStatus no finally
  const appSrc = readProjectFile('src/App.tsx');
  assert.match(appSrc, /let shouldCommitStatus = true;/);
  assert.match(appSrc, /if \(concurrencyAction === 'skip_in_flight'\) \{\s*shouldCommitStatus = false;\s*return;/);
  assert.match(appSrc, /if \(active && shouldCommitStatus\) \{[\s\S]*?setAuthBootStatus\(resolvedAuthState\);/);
});

test('TESTE A.3: Transição direta de boot_gate para admin/owner ou client autenticado sem passar pela vitrine pública', () => {
  assert.equal(
    resolveAppBootScreen({
      authBootStatus: 'authenticated',
      role: 'owner',
      hasUser: true,
    }),
    'admin',
  );
  assert.equal(
    resolveAppBootScreen({
      authBootStatus: 'authenticated',
      role: 'admin',
      hasUser: true,
    }),
    'admin',
  );
  assert.equal(
    resolveAppBootScreen({
      authBootStatus: 'authenticated',
      role: 'client',
      hasUser: true,
    }),
    'client',
  );
});

test('TESTE A.4: TOKEN_REFRESHED mantém sessão autenticada sem limpar usuário e AdminPortalApp usa BrandBootGate', () => {
  const appSrc = readProjectFile('src/App.tsx');
  assert.match(appSrc, /options\?\.authEvent === 'TOKEN_REFRESHED'\s*&&\s*isAuthenticatedRef\.current/);
  assert.match(appSrc, /<BrandBootGate\b/);

  const adminPortalSrc = readProjectFile('src/components/admin/AdminPortalApp.tsx');
  assert.match(adminPortalSrc, /if \(checkingSession\)\s*\{\s*return <BrandBootGate/);

  // index.html deve usar a logo oficial atual no fallback estático de boot
  const indexHtml = readProjectFile('index.html');
  assert.match(indexHtml, /WhatsApp_Image_2026-12-06_at_11\.19\.50_e4321b7e\.jpeg/);
  assert.doesNotMatch(indexHtml, /mq-logo-512-v4\.png/);
});

test('TESTE A.5: Sem sessão ou após logout explícito limpa todos os hints e exibe vitrine pública', () => {
  const localStore = createMemoryStorage({
    [MQ_AUTH_SESSION_HINT_KEY]: JSON.stringify({ hasSession: true, role: 'client' }),
    'sb-proj-auth-token': JSON.stringify({ access_token: 'abc1234567890' }),
    mq_admin_session_token: 'secret-token',
  });
  const sessionStore = createMemoryStorage({
    mq_admin_session_active: '1',
  });

  assert.equal(hasPersistedSessionHint(localStore, sessionStore), true);
  clearPrivateBrowserSessionState(localStore, sessionStore);
  clearAuthSessionHint(localStore);

  assert.equal(hasPersistedSessionHint(localStore, sessionStore), false);
  assert.equal(localStore.getItem(MQ_AUTH_SESSION_HINT_KEY), null);
  assert.equal(localStore.getItem('sb-proj-auth-token'), null);
  assert.equal(sessionStore.getItem('mq_admin_session_active'), null);

  assert.equal(
    resolveAppBootScreen({
      authBootStatus: 'unauthenticated',
      role: null,
      hasUser: false,
    }),
    'public_showcase',
  );
});

// ============================================================================
// TESTE B — POLÍTICAS DINÂMICAS DO ESTÚDIO (ZERO HARDCODE)
// ============================================================================

test('TESTE B.1: Avaliação dinâmica respeita alterações de prazo do Admin (6h vs 48h) e NUNCA cancela livremente fora do prazo', () => {
  // Referência fixa: 2026-12-22 10:00 America/Manaus (UTC-4 => 14:00Z)
  const fixedNow = new Date('2026-12-22T14:00:00.000Z');
  // Agendamento em 12 horas: 2026-12-22 22:00 Manaus
  const policy6h: StudioSchedulePolicies = normalizeStudioSchedulePolicies({
    studio_timezone: 'America/Manaus',
    cancellation_deadline_hours: 6,
    delay_tolerance_minutes: 10,
    slot_interval_minutes: 30,
  });
  const policy48h: StudioSchedulePolicies = normalizeStudioSchedulePolicies({
    studio_timezone: 'America/Manaus',
    cancellation_deadline_hours: 48,
    delay_tolerance_minutes: 30,
    slot_interval_minutes: 30,
  });

  const evalUnder6h = evaluateLocalAppointmentPolicy({
    appointmentId: 'apt-1',
    scheduledDate: '2026-12-22',
    startTime: '22:00',
    status: 'confirmed',
    policies: policy6h,
    now: fixedNow,
  });
  assert.equal(evalUnder6h.isWithinCancellationDeadline, true);
  assert.equal(evalUnder6h.canClientCancelDirectly, true);
  assert.equal(evalUnder6h.canClientRequestLateCancellation, false);
  assert.equal(evalUnder6h.cancellationDeadlineHours, 6);

  const evalUnder48h = evaluateLocalAppointmentPolicy({
    appointmentId: 'apt-1',
    scheduledDate: '2026-12-22',
    startTime: '22:00',
    status: 'confirmed',
    policies: policy48h,
    now: fixedNow,
  });
  assert.equal(evalUnder48h.isWithinCancellationDeadline, false);
  assert.equal(evalUnder48h.canClientCancelDirectly, false);
  assert.equal(evalUnder48h.canClientRequestLateCancellation, true);
  assert.equal(evalUnder48h.cancellationDeadlineHours, 48);
  assert.match(evalUnder48h.policySummaryMessage, /48 horas/);

  // Normalização de payload vindo da RPC get_appointment_policy_evaluation
  const normalizedRpc = normalizeAppointmentPolicyEvaluation({
    ok: true,
    appointment_id: 'apt-rpc',
    status: 'confirmed',
    cancellation_deadline_hours: 12,
    delay_tolerance_minutes: 20,
    is_within_cancellation_deadline: false,
    is_past_tolerance: false,
    can_client_cancel_directly: false,
    can_client_request_late_cancellation: true,
  });
  assert.equal(normalizedRpc.cancellationDeadlineHours, 12);
  assert.equal(normalizedRpc.delayToleranceMinutes, 20);
  assert.equal(normalizedRpc.canClientCancelDirectly, false);
  assert.equal(normalizedRpc.canClientRequestLateCancellation, true);
  assert.equal(formatDeadlineHoursLabel(1), '1 hora');
  assert.equal(formatToleranceMinutesLabel(20), '20 min');
});

test('TESTE B.2: Zero hardcode de 24h ou 15 min no Portal do Cliente e invalidação completa ao salvar configurações no Admin', () => {
  const clientAptsSrc = readProjectFile('src/components/client/ClientAppointmentsView.tsx');
  const clientBookingSrc = readProjectFile('src/components/client/ClientBookingView.tsx');

  // Nenhum texto fixo "24h" / "24 horas" / "15 min" / "15 minutos" nos componentes do cliente
  assert.doesNotMatch(clientAptsSrc, /\b24\s*h(oras?)?\b/i);
  assert.doesNotMatch(clientAptsSrc, /\b15\s*min(utos?)?\b/i);
  assert.doesNotMatch(clientBookingSrc, /\b24\s*h(oras?)?\b/i);
  assert.doesNotMatch(clientBookingSrc, /\b15\s*min(utos?)?\b/i);

  // AdminScheduleSettingsManager invalida todas as chaves críticas ao salvar
  const settingsMgrSrc = readProjectFile('src/components/admin/AdminScheduleSettingsManager.tsx');
  assert.match(settingsMgrSrc, /'studio_policies'/);
  assert.match(settingsMgrSrc, /'settings'/);
  assert.match(settingsMgrSrc, /'appointments'/);
  assert.match(settingsMgrSrc, /'pendencies'/);
  assert.match(settingsMgrSrc, /'boot'/);

  // appointmentsService consome as 4 RPCs oficiais do Supabase
  const aptSvcSrc = readProjectFile('src/services/appointmentsService.ts');
  assert.match(aptSvcSrc, /get_studio_schedule_policies/);
  assert.match(aptSvcSrc, /get_appointment_policy_evaluation/);
  assert.match(aptSvcSrc, /client_cancel_appointment_with_policy/);
  assert.match(aptSvcSrc, /client_request_reschedule_strict/);
});

// ============================================================================
// TESTE C — REAGENDAMENTO POR PERDA DE TEMPO (CONTRATO + UI)
// ============================================================================

test('TESTE C: Detecção de horário ultrapassado respeita tolerância dinâmica e exibe badge/botão + RPC estrita', () => {
  // Referência fixa: 2026-12-22 10:25 Manaus (UTC-4 => 14:25Z)
  const fixedNow = new Date('2026-12-22T14:25:00.000Z');

  // Horário 10:00 (25 min atrás) com tolerância de 15 min => ultrapassou!
  assert.equal(
    isAppointmentMissedTimeClientView({
      scheduledDate: '2026-12-22',
      startTime: '10:00',
      status: 'confirmed',
      delayToleranceMinutes: 15,
      now: fixedNow,
    }),
    true,
  );

  // Horário 10:00 (25 min atrás) com tolerância de 30 min => ainda dentro da tolerância!
  assert.equal(
    isAppointmentMissedTimeClientView({
      scheduledDate: '2026-12-22',
      startTime: '10:00',
      status: 'confirmed',
      delayToleranceMinutes: 30,
      now: fixedNow,
    }),
    false,
  );

  // Status suspended e missed_deadline são sempre elegíveis para solicitar reagendamento
  assert.equal(
    isAppointmentMissedTimeClientView({
      scheduledDate: '2026-12-22',
      startTime: '18:00',
      status: 'suspended',
      delayToleranceMinutes: 15,
      now: fixedNow,
    }),
    true,
  );
  assert.equal(
    isAppointmentMissedTimeClientView({
      scheduledDate: '2026-12-22',
      startTime: '18:00',
      status: 'missed_deadline',
      delayToleranceMinutes: 15,
      now: fixedNow,
    }),
    true,
  );

  // Confirma contrato visual e parâmetros exatos da RPC
  const clientAptsSrc = readProjectFile('src/components/client/ClientAppointmentsView.tsx');
  assert.match(
    clientAptsSrc,
    /Horário ultrapassado - disponível para solicitar reagendamento/,
  );
  assert.match(clientAptsSrc, /Solicitar Reagendamento/);
  assert.match(clientAptsSrc, /data-testid="cancel-policy-modal"/);

  const aptSvcSrc = readProjectFile('src/services/appointmentsService.ts');
  assert.match(aptSvcSrc, /p_appointment_id/);
  assert.match(aptSvcSrc, /p_new_date/);
  assert.match(aptSvcSrc, /p_new_start_time/);
  assert.match(aptSvcSrc, /p_new_reason/);
  assert.match(aptSvcSrc, /p_client_note/);
});

// ============================================================================
// TESTE D — PENDÊNCIAS PERSISTENTES DO ADMIN + RESOLUÇÃO ATÔMICA
// ============================================================================

test('TESTE D.1: Banner persistente visível quando totalOpen > 0 e desaparece quando totalOpen === 0', () => {
  const openItems = [
    normalizePendencyRow({
      id: 'p-1',
      pendency_type: 'unresolved_past_appointment',
      status: 'open',
      appointment_id: 'a-1',
      client_name: 'Ana Paula',
      service_name: 'Alongamento Fibra',
      appointment_date: '2026-12-21',
      start_time: '09:00',
    }),
    normalizePendencyRow({
      id: 'p-2',
      pendency_type: 'missed_time_reschedule',
      status: 'open',
      appointment_id: 'a-2',
      client_name: 'Beatriz Silva',
      service_name: 'Manutenção',
      appointment_date: '2026-12-22',
      start_time: '10:00',
      new_appointment_date: '2026-12-24',
      new_start_time: '14:00',
    }),
    normalizePendencyRow({
      id: 'p-3',
      pendency_type: 'late_cancellation_request',
      status: 'open',
      appointment_id: 'a-3',
      client_name: 'Carla Mendes',
      service_name: 'Banho de Gel',
      appointment_date: '2026-12-22',
      start_time: '15:00',
    }),
    normalizePendencyRow({
      id: 'p-4',
      pendency_type: 'overdue_deferred_payment',
      status: 'open',
      appointment_id: 'a-4',
      client_name: 'Daniela Costa',
      service_name: 'Spa dos Pés',
      due_date: '2026-12-20',
      amount_pending: 120,
    }),
  ];

  const openSummary = summarizeAdminPendencies(openItems, {
    todayIso: '2026-12-22',
  });
  const openBanner = buildActivePendenciesBannerData(openSummary);

  assert.equal(openBanner.visible, true);
  assert.equal(openBanner.totalOpenCount, 4);
  assert.equal(openBanner.overdueAppointmentsCount, 1);
  assert.equal(openBanner.missedTimeOrLateRescheduleCount, 1);
  assert.equal(openBanner.lateCancellationCount, 1);
  assert.equal(openBanner.overduePaymentsCount, 1);
  assert.equal(openBanner.summaryChips.length, 4);

  // Quando todas forem resolvidas, o banner desaparece automaticamente
  const emptySummary = summarizeAdminPendencies([], { todayIso: '2026-12-22' });
  const emptyBanner = buildActivePendenciesBannerData(emptySummary);
  assert.equal(emptyBanner.visible, false);
  assert.equal(emptyBanner.totalOpenCount, 0);
  assert.equal(emptyBanner.summaryChips.length, 0);
});

test('TESTE D.2: Banner não pode ser fechado manualmente, modal resolve reagendamentos estritos atomicamente e serviços invalidam caches', () => {
  const bannerSrc = readProjectFile('src/components/admin/AdminActivePendenciesBanner.tsx');
  assert.match(bannerSrc, /data-testid="admin-active-pendencies-banner"/);
  assert.match(bannerSrc, /Resolver pendências/);
  // Sem botão de fechar/dispensar (X / onDismiss / onClose)
  assert.doesNotMatch(bannerSrc, /\bonDismiss\b|\bonClose\b|aria-label="Fechar"/i);

  const modalSrc = readProjectFile('src/components/AdminPendenciesModal.tsx');
  assert.match(modalSrc, /handleStrictRescheduleDecision/);
  assert.match(modalSrc, /resolveAdminPendencyAction/);
  assert.match(modalSrc, /approve_reschedule/);
  assert.match(modalSrc, /reject_reschedule/);
  assert.match(modalSrc, /mark_no_show/);
  assert.match(modalSrc, /cancel_appointment/);

  const pendSvcSrc = readProjectFile('src/services/pendenciesService.ts');
  assert.match(pendSvcSrc, /admin_resolve_pendency_action/);
  assert.match(pendSvcSrc, /triggerBotWorker/);
  assert.match(pendSvcSrc, /triggerFinancialRefresh/);
  assert.match(pendSvcSrc, /'agenda_grid'/);
  assert.match(pendSvcSrc, /'cash_overview'/);
  assert.match(pendSvcSrc, /'admin_notifications'/);
});

// ============================================================================
// TESTE E — VERCEL HOBBY (<= 12 ROTAS), ZERO "&" E ZERO REGRESSÕES
// ============================================================================

test('TESTE E: Limite Vercel Hobby (<= 12 rotas diretas em /api/*.ts), zero "&" na UI nova e botões mobile limpos intactos', () => {
  const apiDir = path.join(ROOT, 'api');
  const directRoutes = fs
    .readdirSync(apiDir)
    .filter((entry) => entry.endsWith('.ts') && !entry.startsWith('_'));
  assert.ok(
    directRoutes.length <= 12,
    `Esperado <= 12 rotas diretas em /api/*.ts, encontrado ${directRoutes.length}: ${directRoutes.join(', ')}`,
  );

  // Zero "&" em textos visíveis dos novos componentes
  const bannerSrc = readProjectFile('src/components/admin/AdminActivePendenciesBanner.tsx');
  const bootGateSrc = readProjectFile('src/components/brand/BrandBootGate.tsx');
  const visibleLiterals = [...bannerSrc.matchAll(/'([^']+)'|"([^"]+)"/g)]
    .map((m) => m[1] ?? m[2] ?? '')
    .filter((s) => !s.includes('&&') && s.includes(' & '));
  assert.equal(visibleLiterals.length, 0, `Encontrado " & " na UI: ${visibleLiterals.join(', ')}`);
  assert.doesNotMatch(bootGateSrc, / & /);

  // Botões mobile Fila de Hoje e Notificações sem números
  const dashboardSrc = readProjectFile('src/components/admin/AdminDashboardView.tsx');
  assert.match(dashboardSrc, /Fila de Hoje/);
  assert.match(dashboardSrc, /Notificações/);
});
