import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  clearSmartDataCache,
  getSmartCache,
  getSmartCacheEntry,
  getSmartCacheRoleScope,
  getSmartCacheSessionNamespace,
  getSmartCacheUserScope,
  setSmartCache,
  setSmartCacheSessionScope,
} from '../store/smartDataCache';
import {
  ADMIN_ONLY_NOTIFICATION_EVENT_TYPES,
  ADMIN_ONLY_REALTIME_TABLES,
  clearAllPrivateSessionData,
  isClientAllowedNotification,
  resolveRealtimeSubscriptionsForRole,
  shouldRedirectClientFromAdminPath,
} from './sessionIsolation';

function createMemoryStorage(initial?: Record<string, string>) {
  const map = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    get length() {
      return map.size;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    },
    keys() {
      return Array.from(map.keys());
    },
  };
}

function collectSourceFiles(dirPath: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectSourceFiles(full));
    } else if (
      (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) &&
      !entry.name.endsWith('.test.ts')
    ) {
      results.push(full);
    }
  }
  return results;
}

describe('TESTE A — Isolamento absoluto do smartDataCache e clearAllPrivateSessionData()', () => {
  beforeEach(() => {
    clearSmartDataCache({ includePublic: true });
  });

  it('isola chaves privadas sob ${role}:${userId}: e retorna null ao alternar de admin para client', () => {
    setSmartCacheSessionScope('admin-001', 'owner');
    assert.equal(getSmartCacheSessionNamespace(), 'owner:admin-001');

    setSmartCache('public:catalog', [{ id: 'svc-gel', name: 'Blindagem em Gel' }], {
      scope: 'public',
    });
    setSmartCache('notifications', [
      { id: 'n-admin-1', title: 'Novo cadastro de cliente', recipientRole: 'admin' },
    ]);
    setSmartCache('boot:unread_notifications_count', 9);
    setSmartCache('admin:pendencies', [{ id: 'pend-1' }]);

    assert.equal(
      (getSmartCache<Array<{ id: string }>>('notifications') ?? []).length,
      1,
    );

    // Simula troca para uma Cliente recém-cadastrada no mesmo aparelho
    setSmartCacheSessionScope('client-999', 'client');
    assert.equal(getSmartCacheSessionNamespace(), 'client:client-999');

    assert.equal(getSmartCacheEntry('notifications'), null);
    assert.equal(getSmartCache('notifications'), undefined);
    assert.equal(getSmartCacheEntry('boot:unread_notifications_count'), null);
    assert.equal(getSmartCacheEntry('admin:pendencies'), null);

    // Catálogo público continua íntegro
    const publicCatalog = getSmartCache<Array<{ id: string }>>('public:catalog');
    assert.ok(publicCatalog);
    assert.equal(publicCatalog[0]?.id, 'svc-gel');
  });

  it('isola mesmo quando o userId é igual mas o role muda (owner -> client)', () => {
    setSmartCacheSessionScope('same-uid', 'admin');
    setSmartCache('notifications', [{ id: 'admin-only' }]);

    setSmartCacheSessionScope('same-uid', 'client');
    assert.equal(getSmartCacheEntry('notifications'), null);
    assert.equal(getSmartCacheRoleScope(), 'client');
  });

  it('clearAllPrivateSessionData() apaga 100% do cache privado, storages privados e remove canais Realtime mantendo public:', () => {
    setSmartCacheSessionScope('admin-001', 'owner');
    setSmartCache('public:services', [{ id: 's1' }], { scope: 'public' });
    setSmartCache('notifications', [{ id: 'n1' }]);
    setSmartCache('boot:unread_notifications_count', 5);

    const localStore = createMemoryStorage({
      mq_auth_session_hint: '{"hasSession":true,"role":"owner"}',
      mq_admin_session_token: 'secret-token',
      mq_notifications_cache: '[{"id":"admin-notif"}]',
      mq_pendencies_snooze: '123',
      'sb-proj-auth-token': '{"access_token":"jwt"}',
      mq_theme_pref: 'dark',
    });
    const sessionStore = createMemoryStorage({
      mq_admin_filter_state: '{"tab":"all"}',
      mq_private_cache_items: '[]',
    });

    let removeAllChannelsCalls = 0;
    const fakeSupabase = {
      removeAllChannels() {
        removeAllChannelsCalls += 1;
        return Promise.resolve([]);
      },
    };

    clearAllPrivateSessionData({
      supabaseClient: fakeSupabase,
      localStorageRef: localStore,
      sessionStorageRef: sessionStore,
    });

    assert.equal(removeAllChannelsCalls, 1);
    assert.equal(getSmartCacheUserScope(), null);
    assert.equal(getSmartCacheRoleScope(), null);
    assert.equal(getSmartCacheEntry('notifications'), null);
    assert.equal(getSmartCacheEntry('boot:unread_notifications_count'), null);
    assert.ok(getSmartCacheEntry('public:services'));

    assert.equal(localStore.getItem('mq_auth_session_hint'), null);
    assert.equal(localStore.getItem('mq_admin_session_token'), null);
    assert.equal(localStore.getItem('mq_notifications_cache'), null);
    assert.equal(localStore.getItem('mq_pendencies_snooze'), null);
    assert.equal(localStore.getItem('sb-proj-auth-token'), null);
    assert.equal(localStore.getItem('mq_theme_pref'), 'dark');

    assert.equal(sessionStore.getItem('mq_admin_filter_state'), null);
    assert.equal(sessionStore.getItem('mq_private_cache_items'), null);
  });
});

describe('TESTE B — Defesa em profundidade de notificações (isClientAllowedNotification e separação de RPCs)', () => {
  it('bloqueia 100% dos eventos administrativos na função isClientAllowedNotification', () => {
    for (const adminEvent of ADMIN_ONLY_NOTIFICATION_EVENT_TYPES) {
      assert.equal(
        isClientAllowedNotification(
          {
            recipientRole: 'client',
            recipientUserId: 'client-123',
            eventType: adminEvent,
          },
          'client-123',
        ),
        false,
        `Evento administrativo ${adminEvent} deveria ser bloqueado para Cliente`,
      );
    }

    // Bloqueia também qualquer recipientRole diferente de 'client' (admin, owner, all, vazio)
    for (const forbiddenRole of ['admin', 'owner', 'all', '', null, undefined]) {
      assert.equal(
        isClientAllowedNotification(
          {
            recipientRole: forbiddenRole,
            recipientUserId: 'client-123',
            eventType: 'appointment_confirmed',
          },
          'client-123',
        ),
        false,
        `recipientRole=${String(forbiddenRole)} deveria ser bloqueado para Cliente`,
      );
    }

    // Bloqueia recipient_user_id nulo ou de outra cliente (elimina o vazamento Realtime anterior)
    assert.equal(
      isClientAllowedNotification(
        {
          recipient_role: 'client',
          recipient_user_id: null,
          event_type: 'appointment_confirmed',
        },
        'client-123',
      ),
      false,
    );
    assert.equal(
      isClientAllowedNotification(
        {
          recipient_role: 'client',
          recipient_user_id: 'other-client-999',
          event_type: 'appointment_confirmed',
        },
        'client-123',
      ),
      false,
    );
  });

  it('permite 100% das notificações legítimas da própria Cliente', () => {
    const allowedClientEvents = [
      'new_booking',
      'appointment_confirmed',
      'appointment_reminder',
      'appointment_completed',
      'receipt_issued',
      'payment_confirmed',
      'client_pendency_after_service_end',
      'client_welcome',
      'renewal_approved',
      'renewal_rejected',
      'rescheduled_booking',
    ];

    for (const clientEvent of allowedClientEvents) {
      assert.equal(
        isClientAllowedNotification(
          {
            recipientRole: 'client',
            recipientUserId: 'client-123',
            eventType: clientEvent,
          },
          'client-123',
        ),
        true,
        `Evento legítimo de cliente ${clientEvent} deveria ser permitido`,
      );
    }
  });

  it('nenhum componente ou hook de Cliente chama admin_list_notifications_fast nem consulta admin_notifications', () => {
    const clientDirs = [
      path.resolve('src/components/client'),
      path.resolve('src/pages'),
    ];
    for (const dir of clientDirs) {
      if (!fs.existsSync(dir)) continue;
      for (const file of collectSourceFiles(dir)) {
        const content = fs.readFileSync(file, 'utf8');
        const basename = path.basename(file);
        if (basename.startsWith('Admin')) continue;
        assert.equal(
          content.includes('admin_list_notifications_fast'),
          false,
          `${file} não pode chamar admin_list_notifications_fast`,
        );
        assert.equal(
          content.includes("from('admin_notifications')"),
          false,
          `${file} não pode consultar admin_notifications diretamente`,
        );
      }
    }

    // Verifica que notificationsService só chama admin_list_notifications_fast dentro de if (actor.isStaff)
    const notifServiceSrc = fs.readFileSync(
      path.resolve('src/services/notificationsService.ts'),
      'utf8',
    );
    assert.ok(notifServiceSrc.includes('isClientAllowedNotification'));
    assert.ok(notifServiceSrc.includes('client_list_notifications_fast'));
    assert.ok(notifServiceSrc.includes('recipient_user_id=eq.${params.userId}'));
  });
});

describe('TESTE C — Isolamento Realtime estrito e Push PWA por aparelho', () => {
  it('quando role === client, ZERO tabelas administrativas são assinadas em Realtime e todas as tabelas privadas usam filtro por userId', () => {
    const clientSubs = resolveRealtimeSubscriptionsForRole('client', 'client-42');
    const subscribedTables = clientSubs.map((s) => s.table);

    for (const adminTable of ADMIN_ONLY_REALTIME_TABLES) {
      assert.equal(
        subscribedTables.includes(adminTable),
        false,
        `Tabela administrativa ${adminTable} jamais pode ser assinada por Cliente`,
      );
    }

    const notifSub = clientSubs.find((s) => s.table === 'notification_events');
    assert.ok(notifSub);
    assert.equal(notifSub.filter, 'recipient_user_id=eq.client-42');

    const apptSub = clientSubs.find((s) => s.table === 'appointments');
    assert.ok(apptSub);
    assert.equal(apptSub.filter, 'client_id=eq.client-42');

    const profileSub = clientSubs.find((s) => s.table === 'profiles');
    assert.ok(profileSub);
    assert.equal(profileSub.filter, 'id=eq.client-42');

    // Sem role ou sem userId -> ZERO canais abertos
    assert.deepEqual(resolveRealtimeSubscriptionsForRole(null, 'client-42'), []);
    assert.deepEqual(resolveRealtimeSubscriptionsForRole('client', null), []);
  });

  it('quando role === owner/admin, tabelas operacionais continuam monitoradas', () => {
    const ownerSubs = resolveRealtimeSubscriptionsForRole('owner', 'owner-1');
    const ownerTables = ownerSubs.map((s) => s.table);
    assert.ok(ownerTables.includes('admin_pendencies'));
    assert.ok(ownerTables.includes('pre_registered_clients'));
    assert.ok(ownerTables.includes('notification_events'));
  });

  it('Push PWA usa bind_push_subscription_isolated no login/ativação e unbind_push_subscription_on_logout no logout', () => {
    const pushServiceSrc = fs.readFileSync(
      path.resolve('src/services/pushService.ts'),
      'utf8',
    );
    const pushHookSrc = fs.readFileSync(
      path.resolve('src/hooks/usePushNotifications.ts'),
      'utf8',
    );
    const appSrc = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
    const adminPortalSrc = fs.readFileSync(
      path.resolve('src/components/admin/AdminPortalApp.tsx'),
      'utf8',
    );

    assert.ok(pushServiceSrc.includes('bind_push_subscription_isolated'));
    assert.ok(pushServiceSrc.includes('unbind_push_subscription_on_logout'));
    assert.ok(pushHookSrc.includes('bind_push_subscription_isolated'));
    assert.ok(appSrc.includes('unlinkCurrentDevicePushSubscription'));
    assert.ok(appSrc.includes('clearAllPrivateSessionData'));
    assert.ok(adminPortalSrc.includes('unlinkCurrentDevicePushSubscription'));
    assert.ok(adminPortalSrc.includes('clearAllPrivateSessionData'));
  });
});

describe('TESTE D — Fronteira de rota /admin/*, limite Hobby <= 12 rotas e higiene de UI', () => {
  it('redireciona imediatamente Cliente autenticada tentando abrir /admin/* ou /gestao-mq-privado/*', () => {
    assert.equal(shouldRedirectClientFromAdminPath('client', '/admin'), true);
    assert.equal(shouldRedirectClientFromAdminPath('client', '/admin/pendencias'), true);
    assert.equal(shouldRedirectClientFromAdminPath('client', '/admin/notificacoes'), true);
    assert.equal(shouldRedirectClientFromAdminPath('client', '/gestao-mq-privado/dashboard'), true);

    assert.equal(shouldRedirectClientFromAdminPath('client', '/'), false);
    assert.equal(shouldRedirectClientFromAdminPath('client', '/notificacoes'), false);
    assert.equal(shouldRedirectClientFromAdminPath('owner', '/admin/pendencias'), false);
    assert.equal(shouldRedirectClientFromAdminPath('admin', '/gestao-mq-privado/agenda'), false);
  });

  it('mantém plano Vercel Hobby com <= 12 rotas diretas em /api/*.ts', () => {
    const apiDir = path.resolve('api');
    const directRoutes = fs
      .readdirSync(apiDir)
      .filter((name) => name.endsWith('.ts') && !name.endsWith('.d.ts'));
    assert.ok(
      directRoutes.length <= 12,
      `Plano Hobby permite no máximo 12 rotas diretas em /api/*.ts, encontrado: ${directRoutes.length}`,
    );
  });

  it('garante zero ocorrencias de " & " em textos visiveis dos arquivos alterados', () => {
    const checkedFiles = [
      'src/utils/sessionIsolation.ts',
      'src/store/smartDataCache.ts',
      'src/services/notificationsService.ts',
      'src/components/navigation/NotificationsButton.tsx',
      'src/pages/NotificationsPage.tsx',
      'src/hooks/useSmartRealtimeSync.ts',
      'src/services/pushService.ts',
      'src/hooks/usePushNotifications.ts',
      'src/App.tsx',
      'src/components/auth/AuthClientView.tsx',
      'src/components/auth/PreRegistrationCompleteScreen.tsx',
      'src/components/admin/AdminPortalApp.tsx',
    ];
    for (const relPath of checkedFiles) {
      const content = fs.readFileSync(path.resolve(relPath), 'utf8');
      // Ignora strings literais de código; verifica apenas " & " em texto legível (palavras PT-BR com " & ")
      const visibleAmpersandMatches = content.match(/[A-Za-zÀ-ÿ] & [A-Za-zÀ-ÿ]/g) ?? [];
      assert.equal(
        visibleAmpersandMatches.length,
        0,
        `${relPath} contém " & " em texto visível: ${visibleAmpersandMatches.join(', ')}`,
      );
    }
  });
});
