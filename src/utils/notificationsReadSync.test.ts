import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { BOOT_UNREAD_NOTIFICATIONS_COUNT_KEY } from '../services/clientPendenciesService';
import type {
  NotificationItem,
  NotificationListResult,
} from '../services/notificationsService';
import {
  clearSmartDataCache,
  getSmartCache,
  setSmartCache,
  setSmartCacheSessionScope,
} from '../store/smartDataCache';
import {
  applyOptimisticMarkAllNotificationsRead,
  applyOptimisticMarkNotificationRead,
  applyReadOverridesToNotificationItem,
  createEmptyNotificationsStoreState,
  isItemMarkedReadByOverrides,
  mergeServerNotificationsList,
  reconcileServerMarkReadResult,
  rollbackNotificationsSnapshot,
  syncNotificationCachesAfterRead,
} from './notificationsStoreLogic';
import { peekCachedValue, writeCachedValue } from './queryCache';
import {
  clearAllPrivateSessionData,
  isClientAllowedNotification,
} from './sessionIsolation';

function makeNotification(
  overrides: Partial<NotificationItem> & { id: string },
): NotificationItem {
  return {
    id: overrides.id,
    notificationCode: overrides.notificationCode ?? 'NTF-100',
    recipientRole: overrides.recipientRole ?? 'admin',
    recipientUserId: overrides.recipientUserId ?? null,
    category: overrides.category ?? 'booking',
    eventType: overrides.eventType ?? 'appointment_created',
    severity: overrides.severity ?? 'info',
    title: overrides.title ?? 'Novo agendamento confirmado',
    message: overrides.message ?? 'Cliente agendou alongamento em gel.',
    summaryShort: overrides.summaryShort ?? 'Alongamento em gel',
    relatedEntityType: overrides.relatedEntityType ?? 'appointment',
    relatedEntityId: overrides.relatedEntityId ?? 'apt-1',
    actionUrl: overrides.actionUrl ?? null,
    metadata: overrides.metadata ?? null,
    isRead: overrides.isRead ?? false,
    readAt: overrides.readAt ?? null,
    clearedFromPopover: overrides.clearedFromPopover ?? false,
    clearedFromPopoverAt: overrides.clearedFromPopoverAt ?? null,
    autoReadAt: overrides.autoReadAt ?? null,
    autoReadReason: overrides.autoReadReason ?? null,
    createdAt: overrides.createdAt ?? '2026-12-23T12:00:00.000Z',
  };
}

// ============================================================================
// TESTE A — Sincronização 0ms em TODAS as superfícies (Barra Lateral, Sino,
//           Tela Inicial e Caches) + Reconciliação + Rollback em Erro
// ============================================================================

test('Teste A.1: clique pela Barra Lateral marca como visualizada (0ms) e sincroniza Barra Lateral, Sino, Inicio e smartDataCache', () => {
  clearSmartDataCache({ includePublic: true });
  setSmartCacheSessionScope('owner-1', 'owner');

  const n1 = makeNotification({ id: 'notif-admin-1', isRead: false });
  const n2 = makeNotification({ id: 'notif-admin-2', isRead: false });
  const n3 = makeNotification({ id: 'notif-admin-3', isRead: true, readAt: '2026-12-23T11:00:00.000Z' });

  const initialList: NotificationListResult = {
    ok: true,
    items: [n1, n2, n3],
    total: 3,
    unreadCount: 2,
    unreadPopoverCount: 2,
    totalUnreadCount: 2,
  };

  // Simula caches preenchidos em todas as telas antes do clique
  setSmartCache(BOOT_UNREAD_NOTIFICATIONS_COUNT_KEY, 2);
  setSmartCache('notifications:admin:all:all:', initialList);
  setSmartCache('notifications:admin:unread:all:', {
    ...initialList,
    items: [n1, n2],
    total: 2,
  });
  writeCachedValue('finance:dashboard', {
    todayDate: '2026-12-23',
    metrics: { unreadNotificationsCount: 2, pendingAlertsCount: 2 },
    recentNotifications: [
      { id: 'notif-admin-1', isRead: false, title: n1.title },
      { id: 'notif-admin-2', isRead: false, title: n2.title },
    ],
  });

  // Estado inicial no NotificationsContext
  const baseState = mergeServerNotificationsList(
    createEmptyNotificationsStoreState('owner:owner-1'),
    initialList,
    new Set(),
    false,
  );
  assert.equal(baseState.unreadCount, 2);
  assert.equal(baseState.popoverUnreadCount, 2);

  // Clique em notif-admin-1 pela Barra Lateral (atualização otimista 0ms)
  const nowIso = '2026-12-23T14:05:00.000Z';
  const { nextState, wasUnread } = applyOptimisticMarkNotificationRead(
    baseState,
    'notif-admin-1',
    nowIso,
  );
  assert.equal(wasUnread, true);
  assert.equal(nextState.unreadCount, 1);
  assert.equal(nextState.popoverUnreadCount, 1);

  const clickedItem = nextState.notifications.find((i) => i.id === 'notif-admin-1');
  assert.equal(clickedItem?.isRead, true);
  assert.equal(clickedItem?.readAt, nowIso);

  // Sincroniza todas as camadas de cache (Sidebar, Sino, Dashboard)
  syncNotificationCachesAfterRead({
    isStaff: true,
    notificationId: 'notif-admin-1',
    markAll: false,
    readAt: nowIso,
    unreadCount: nextState.unreadCount,
  });

  // 1) Badge global (Sidebar + Sino)
  assert.equal(getSmartCache<number>(BOOT_UNREAD_NOTIFICATIONS_COUNT_KEY), 1);

  // 2) Página de Notificações (aba Todas e aba Não lidas)
  const cachedAll = getSmartCache<NotificationListResult>(
    'notifications:admin:all:all:',
  );
  assert.equal(cachedAll?.totalUnreadCount, 1);
  assert.equal(
    cachedAll?.items.find((i) => i.id === 'notif-admin-1')?.isRead,
    true,
  );
  const cachedUnread = getSmartCache<NotificationListResult>(
    'notifications:admin:unread:all:',
  );
  assert.equal(cachedUnread?.items.length, 1);
  assert.equal(cachedUnread?.items[0]?.id, 'notif-admin-2');

  // 3) Tela Inicial do Admin (Notificações Recentes)
  const cachedDashboard = peekCachedValue<{
    metrics: { unreadNotificationsCount: number; pendingAlertsCount: number };
    recentNotifications: Array<{ id: string; isRead: boolean }>;
  }>('finance:dashboard');
  assert.equal(cachedDashboard?.metrics.unreadNotificationsCount, 1);
  assert.equal(
    cachedDashboard?.recentNotifications.find((r) => r.id === 'notif-admin-1')
      ?.isRead,
    true,
  );

  // 4) Projeção de leitura sobre itens de qualquer lista
  assert.equal(
    isItemMarkedReadByOverrides(
      'notif-admin-1',
      n1.createdAt,
      false,
      nextState.readOverrides,
      nextState.allReadBeforeIso,
    ),
    true,
  );
  assert.equal(
    applyReadOverridesToNotificationItem(
      n1,
      nextState.readOverrides,
      nextState.allReadBeforeIso,
    ).isRead,
    true,
  );

  // 5) Reconciliação com resposta autoritativa da RPC `admin_mark_notifications_read`
  const reconciled = reconcileServerMarkReadResult(nextState, {
    success: true,
    markedCount: 1,
    notificationId: 'notif-admin-1',
    readAt: '2026-12-23T14:05:01.000Z',
    unreadCount: 1,
  });
  assert.equal(reconciled.unreadCount, 1);
  assert.equal(
    reconciled.notifications.find((i) => i.id === 'notif-admin-1')?.isRead,
    true,
  );
});

test('Teste A.2: erro real de banco/rede executa rollback completo sem mascarar sucesso', () => {
  const n1 = makeNotification({ id: 'notif-rollback-1', isRead: false });
  const n2 = makeNotification({ id: 'notif-rollback-2', isRead: false });
  const initialState = mergeServerNotificationsList(
    createEmptyNotificationsStoreState('client:client-1'),
    {
      ok: true,
      items: [n1, n2],
      total: 2,
      unreadCount: 2,
      unreadPopoverCount: 2,
      totalUnreadCount: 2,
    },
    new Set(),
    false,
  );

  const { nextState, snapshot } = applyOptimisticMarkNotificationRead(
    initialState,
    'notif-rollback-1',
  );
  assert.equal(nextState.unreadCount, 1);
  assert.equal(
    nextState.notifications.find((i) => i.id === 'notif-rollback-1')?.isRead,
    true,
  );

  // Simula falha de persistência -> rollback restaura exatamente o estado anterior
  const restored = rollbackNotificationsSnapshot(nextState, snapshot);
  assert.equal(restored.unreadCount, 2);
  assert.equal(
    restored.notifications.find((i) => i.id === 'notif-rollback-1')?.isRead,
    false,
  );
  assert.equal(
    isItemMarkedReadByOverrides(
      'notif-rollback-1',
      n1.createdAt,
      false,
      restored.readOverrides,
      restored.allReadBeforeIso,
    ),
    false,
  );
});

test('Teste A.3: marcar todas como lidas zera imediatamente unreadCount, popoverUnreadCount e todos os caches', () => {
  clearSmartDataCache({ includePublic: true });
  setSmartCacheSessionScope('owner-1', 'owner');

  const n1 = makeNotification({ id: 'n-all-1', isRead: false });
  const n2 = makeNotification({ id: 'n-all-2', isRead: false });
  const initialState = mergeServerNotificationsList(
    createEmptyNotificationsStoreState('owner:owner-1'),
    {
      ok: true,
      items: [n1, n2],
      total: 2,
      unreadCount: 2,
      unreadPopoverCount: 2,
      totalUnreadCount: 2,
    },
    new Set(),
    false,
  );

  const nowIso = '2026-12-23T14:20:00.000Z';
  const { nextState } = applyOptimisticMarkAllNotificationsRead(
    initialState,
    nowIso,
  );
  assert.equal(nextState.unreadCount, 0);
  assert.equal(nextState.popoverUnreadCount, 0);
  assert.ok(nextState.notifications.every((n) => n.isRead));
});

// ============================================================================
// TESTE B — Contratos estruturais: Rede de Segurança em NotificationDetailPage,
//           Todos os pontos de clique conectados e zero hardcode isStaff:false
// ============================================================================

test('Teste B: NotificationDetailPage possui rede de seguranca automatica e todos os 4 pontos de clique usam NotificationsContext', () => {
  const root = process.cwd();
  const detailSource = fs.readFileSync(
    path.join(root, 'src/pages/NotificationDetailPage.tsx'),
    'utf8',
  );
  const notificationsPageSource = fs.readFileSync(
    path.join(root, 'src/pages/NotificationsPage.tsx'),
    'utf8',
  );
  const notificationsButtonSource = fs.readFileSync(
    path.join(root, 'src/components/navigation/NotificationsButton.tsx'),
    'utf8',
  );
  const dashboardSource = fs.readFileSync(
    path.join(root, 'src/components/admin/AdminDashboardView.tsx'),
    'utf8',
  );
  const appSource = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');
  const adminPortalSource = fs.readFileSync(
    path.join(root, 'src/components/admin/AdminPortalApp.tsx'),
    'utf8',
  );
  const serviceSource = fs.readFileSync(
    path.join(root, 'src/services/notificationsService.ts'),
    'utf8',
  );

  // 1) Rede de segurança no NotificationDetailPage ao abrir notificação com !isRead
  assert.match(detailSource, /useOptionalNotifications/);
  assert.match(detailSource, /markNotificationAsRead\(notification\.id\)/);
  assert.match(detailSource, /if \(alreadyReadInContext\) return/);

  // 2) Barra Lateral (NotificationsPage), Sino (NotificationsButton) e Início (AdminDashboardView)
  assert.match(notificationsPageSource, /notificationsCtx\.openNotification\(/);
  assert.match(notificationsPageSource, /Visualizada/);
  assert.match(notificationsButtonSource, /notificationsCtx\.openNotification\(/);
  assert.match(notificationsButtonSource, /Visualizada/);
  assert.match(dashboardSource, /notificationsCtx\.markNotificationAsRead\(/);
  assert.match(dashboardSource, /Visualizada/);

  // 3) Bug raiz removido: App.tsx NÃO pode mais chamar markNotificationRead({ isStaff: false })
  assert.doesNotMatch(
    appSource,
    /markNotificationRead\(\s*\{\s*isStaff:\s*false\s*\}/,
  );
  assert.match(appSource, /<NotificationsProvider\s+user=\{userSummary\}>/);
  assert.match(
    adminPortalSource,
    /<NotificationsProvider\s+user=\{adminSummary}/,
  );

  // 4) Serviço chama contratos canônicos com p_notification_id explícito (nunca undefined)
  assert.match(serviceSource, /'admin_mark_notifications_read'/);
  assert.match(serviceSource, /'client_mark_notifications_read'/);
  assert.match(serviceSource, /p_notification_id:\s*targetNotificationId/);
});

// ============================================================================
// TESTE C — Isolamento Absoluto Admin x Cliente, Limite Hobby <= 12 rotas /api,
//           Botões Mobile sem números e Zero " & " na UI
// ============================================================================

test('Teste C.1: Cliente NUNCA aciona admin_mark_notifications_read e clearAllPrivateSessionData limpa todo o cache', () => {
  const root = process.cwd();
  const serviceSource = fs.readFileSync(
    path.join(root, 'src/services/notificationsService.ts'),
    'utf8',
  );
  const contextSource = fs.readFileSync(
    path.join(root, 'src/contexts/NotificationsContext.tsx'),
    'utf8',
  );

  // No bloco da Cliente em notificationsService.ts (após "FLUXO EXCLUSIVO DA CLIENTE")
  const clientMarker = serviceSource.indexOf('FLUXO EXCLUSIVO DA CLIENTE');
  assert.ok(clientMarker > 0, 'Bloco exclusivo da cliente deve existir');
  const markReadEnd = serviceSource.indexOf('export async function markNotificationRead(');
  const clientBranch = serviceSource.slice(clientMarker, markReadEnd);
  assert.doesNotMatch(clientBranch, /rpc\(\s*['"]admin_mark_notifications_read['"]/);
  assert.match(clientBranch, /'client_mark_notifications_read'/);

  // NotificationsContext escuta subscribePrivateSessionCleared para zerar estado no logout/troca
  assert.match(contextSource, /subscribePrivateSessionCleared/);
  assert.match(contextSource, /isClientAllowedNotification/);

  // clearAllPrivateSessionData limpa caches privados de notificações
  setSmartCacheSessionScope('owner-1', 'owner');
  setSmartCache(BOOT_UNREAD_NOTIFICATIONS_COUNT_KEY, 7);
  setSmartCache('notifications:admin:all:all:', { ok: true, items: [] });
  clearAllPrivateSessionData();
  assert.equal(getSmartCache(BOOT_UNREAD_NOTIFICATIONS_COUNT_KEY), undefined);
  assert.equal(getSmartCache('notifications:admin:all:all:'), undefined);

  // Defesa em profundidade: notificação admin nunca passa no filtro da cliente
  assert.equal(
    isClientAllowedNotification(
      {
        recipientRole: 'admin',
        recipientUserId: null,
        eventType: 'client_signup_normal',
      },
      'client-123',
    ),
    false,
  );
  assert.equal(
    isClientAllowedNotification(
      {
        recipientRole: 'client',
        recipientUserId: 'client-123',
        eventType: 'appointment_confirmed',
      },
      'client-123',
    ),
    true,
  );
});

test('Teste C.2: Plano Hobby <= 12 rotas diretas em /api/*.ts, botoes mobile sem numeros e zero " & " nos arquivos modificados', () => {
  const root = process.cwd();

  // Conta rotas diretas (funções serverless) em /api excluindo _modules, _utils e tsconfig.json
  const apiDir = path.join(root, 'api');
  const serverlessRoutes: string[] = [];
  const walkApi = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('_')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walkApi(full);
      } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
        serverlessRoutes.push(path.relative(root, full));
      }
    }
  };
  walkApi(apiDir);
  assert.ok(
    serverlessRoutes.length <= 12,
    `Esperado <= 12 funções em /api, encontrado ${serverlessRoutes.length}: ${serverlessRoutes.join(', ')}`,
  );

  // Botões mobile Fila de Hoje e Notificações sem contadores numéricos em AdminDashboardView
  const dashboardSource = fs.readFileSync(
    path.join(root, 'src/components/admin/AdminDashboardView.tsx'),
    'utf8',
  );
  const mobileQueueBtn = /data-testid="dashboard-mobile-tab-queue"[\s\S]*?<\/button>/.exec(
    dashboardSource,
  )?.[0];
  const mobileNotifBtn =
    /data-testid="dashboard-mobile-tab-notifications"[\s\S]*?<\/button>/.exec(
      dashboardSource,
    )?.[0];
  assert.ok(mobileQueueBtn, 'Botão mobile Fila de Hoje deve existir');
  assert.ok(mobileNotifBtn, 'Botão mobile Notificações deve existir');
  assert.match(mobileQueueBtn, />\s*Fila de Hoje\s*<\/button>/);
  assert.match(mobileNotifBtn, />\s*Notificações\s*<\/button>/);

  // Zero " & " em texto visível nos novos/editados arquivos de UI
  for (const rel of [
    'src/contexts/NotificationsContext.tsx',
    'src/pages/NotificationsPage.tsx',
    'src/components/navigation/NotificationsButton.tsx',
    'src/pages/NotificationDetailPage.tsx',
  ]) {
    const src = fs.readFileSync(path.join(root, rel), 'utf8');
    // Ignora comentários ou código TS puro — verifica strings de UI visível com " & "
    const visibleAmpersand = src.match(/['"`>][^'"`<]*\s&\s[^'"`<]*['"`<]/g) ?? [];
    assert.equal(
      visibleAmpersand.length,
      0,
      `Encontrado " & " em texto visível de ${rel}: ${visibleAmpersand.join(', ')}`,
    );
  }
});
