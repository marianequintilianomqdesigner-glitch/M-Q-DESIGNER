import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  ADMIN_HISTORY_DELETE_INVALIDATION_KEYS,
  buildClientReviewRpcPayload,
  CASH_DELETE_INVALIDATION_KEYS,
  CLIENT_HISTORY_DELETE_INVALIDATION_KEYS,
  CLIENT_REVIEW_SUBMIT_INVALIDATION_KEYS,
  extractClientReviewErrorMessage,
  normalizeFastHistoryItem,
  resolveChargedAmount,
} from './historyFinancialSync';
import {
  filterPublicReviewsByService,
  findServiceRatingSummary,
  formatRatingBR,
  formatReviewCountLabel,
  normalizePublicServiceReviewsPayload,
  PREVIEW_PUBLIC_SERVICE_REVIEWS_PAYLOAD,
  sanitizePublicClientDisplayName,
} from './publicServiceReviews';
import {
  clearPrivateBrowserSessionState,
  hasPersistedSessionHint,
  resolveAppBootScreen,
  type StorageLike,
} from './authBootGate';

class MemoryStorage implements StorageLike {
  private readonly map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

test('TESTE A: resolveChargedAmount prioriza sempre valor efetivamente cobrado sobre preço de catálogo', () => {
  assert.equal(
    resolveChargedAmount({
      paymentAmountPaid: 100,
      paymentAmount: 110,
      finalPrice: 120,
      servicePrice: 150,
    }),
    100,
  );
  assert.equal(
    resolveChargedAmount({
      paymentAmountPaid: 0,
      paymentAmount: 95.5,
      finalPrice: 120,
      servicePrice: 150,
    }),
    95.5,
  );
  assert.equal(
    resolveChargedAmount({
      paymentAmountPaid: null,
      finalPrice: 115,
      totalPrice: 130,
      servicePrice: 150,
    }),
    115,
  );
  assert.equal(
    resolveChargedAmount({
      price: 120,
      servicePrice: 180,
    }),
    120,
  );

  const normalized = normalizeFastHistoryItem({
    appointment_id: 'apt-1',
    service_name: 'Aplicação de Fibra de Vidro Mãos',
    scheduled_date: '2026-12-18',
    start_time: '14:00:00',
    status: 'completed',
    amount_paid: 100,
    service_price: 120,
    has_financial_entry: true,
  });
  assert.equal(normalized.amount, 100);
  assert.equal(normalized.hasFinancialEntry, true);
  assert.equal(normalized.canReview, true);

  for (const requiredKey of [
    'cash',
    'cash_overview',
    'monthly_closing',
    'appointments',
    'agenda_grid',
    'history',
    'client_history',
    'payments',
    'receipts',
    'reviews',
    'pending_reviews',
    'dashboard',
    'notifications',
  ]) {
    assert.ok(
      CASH_DELETE_INVALIDATION_KEYS.includes(requiredKey as never),
      `Chave obrigatória ausente em CASH_DELETE_INVALIDATION_KEYS: ${requiredKey}`,
    );
    assert.ok(
      ADMIN_HISTORY_DELETE_INVALIDATION_KEYS.includes(requiredKey as never),
      `Chave obrigatória ausente em ADMIN_HISTORY_DELETE_INVALIDATION_KEYS: ${requiredKey}`,
    );
  }
  assert.ok(CLIENT_HISTORY_DELETE_INVALIDATION_KEYS.includes('client_history'));
  assert.ok(CLIENT_HISTORY_DELETE_INVALIDATION_KEYS.includes('pending_reviews'));
});

test('TESTE B: client_submit_review envia exatamente 4 parâmetros sem undefined e nunca mascara erro como permissão administrativa', () => {
  const payload = buildClientReviewRpcPayload({
    appointmentId: 'apt-999',
    rating: 5,
    comment: '   ',
  });
  assert.deepEqual(payload, {
    p_appointment_id: 'apt-999',
    p_rating: 5,
    p_comment: null,
    p_is_public: true,
  });
  assert.equal(
    Object.values(payload).some((v) => v === undefined),
    false,
  );

  const withComment = buildClientReviewRpcPayload({
    appointmentId: 'apt-999',
    rating: 4,
    comment: ' Excelente atendimento! ',
    isPublic: true,
  });
  assert.equal(withComment.p_comment, 'Excelente atendimento!');
  assert.equal(withComment.p_is_public, true);

  // Nunca retorna mensagem de permissão administrativa para cliente
  const maskedAttempt = extractClientReviewErrorMessage(
    new Error(
      'Sem permissão administrativa para gravar este registro. Verifique sua sessão e tente novamente.',
    ),
  );
  assert.equal(maskedAttempt.toLowerCase().includes('administrativa'), false);

  const rlsAttempt = extractClientReviewErrorMessage({
    message: 'new row violates row-level security policy for table reviews',
  });
  assert.equal(rlsAttempt.toLowerCase().includes('administrativa'), false);

  const serverValidation = extractClientReviewErrorMessage(
    'Somente atendimentos concluídos podem ser avaliados.',
  );
  assert.equal(
    serverValidation,
    'Somente atendimentos concluídos podem ser avaliados.',
  );

  for (const key of [
    'history',
    'client_history',
    'reviews',
    'pending_reviews',
    'public_reviews',
    'notifications',
  ]) {
    assert.ok(
      CLIENT_REVIEW_SUBMIT_INVALIDATION_KEYS.includes(key as never),
      `Chave obrigatória ausente em CLIENT_REVIEW_SUBMIT_INVALIDATION_KEYS: ${key}`,
    );
  }
});

test('TESTE C: avaliações públicas por serviço removem PII, filtram por serviço e formatam notas pt-BR', () => {
  const normalized = normalizePublicServiceReviewsPayload({
    enabled: true,
    total_reviews: 2,
    overall_average: 4.5,
    by_service: [
      {
        service_id: 'svc-1',
        service_name: 'Fibra & Gel',
        average_rating: 5,
        reviews_count: 1,
      },
      {
        service_id: 'svc-2',
        service_name: 'Banho de Gel',
        average_rating: 4,
        reviews_count: 1,
      },
    ],
    reviews: [
      {
        id: 'r1',
        service_id: 'svc-1',
        service_name: 'Fibra & Gel',
        rating: 5,
        comment: 'Acabamento perfeito & natural',
        client_display_name: 'maria@email.com',
        created_at: '2026-12-19T12:00:00Z',
      },
      {
        id: 'r2',
        service_id: 'svc-2',
        service_name: 'Banho de Gel',
        rating: 4,
        comment: 'Muito bom!',
        client_display_name: 'Camila Ferreira',
        created_at: '2026-12-18T12:00:00Z',
      },
    ],
  });

  // Zero PII (e-mail, CPF, telefone)
  assert.equal(normalized.reviews[0].clientDisplayName, 'Cliente verificada');
  assert.equal(
    sanitizePublicClientDisplayName('123.456.789-09'),
    'Cliente verificada',
  );
  assert.equal(
    sanitizePublicClientDisplayName('(69) 99362-6777'),
    'Cliente verificada',
  );
  assert.equal(normalized.reviews[1].clientDisplayName, 'Camila F.');

  // Zero "&"
  assert.equal(normalized.reviews[0].serviceName, 'Fibra e Gel');
  assert.equal(normalized.reviews[0].comment, 'Acabamento perfeito e natural');

  // Filtro por serviço
  assert.equal(filterPublicReviewsByService(normalized.reviews, 'all').length, 2);
  assert.equal(
    filterPublicReviewsByService(normalized.reviews, 'svc-1').length,
    1,
  );
  assert.equal(
    filterPublicReviewsByService(normalized.reviews, 'svc-2')[0].id,
    'r2',
  );

  const summary = findServiceRatingSummary(normalized.byService, {
    id: 'svc-1',
    name: 'Fibra e Gel',
  });
  assert.ok(summary);
  assert.equal(formatRatingBR(4.9), '4,9');
  assert.equal(formatReviewCountLabel(1), '(1 avaliação)');
  assert.equal(formatReviewCountLabel(12), '(12 avaliações)');
  assert.ok(PREVIEW_PUBLIC_SERVICE_REVIEWS_PAYLOAD.reviews.length >= 3);
});

test('TESTE D: authBootGate elimina flash da Vitrine Pública em todos os 4 cenários de boot', () => {
  // Cenário 1: Admin logado + reload -> enquanto checking fica no boot_gate, depois vai direto para admin
  assert.equal(
    resolveAppBootScreen({
      authBootStatus: 'checking',
      role: null,
      hasUser: false,
    }),
    'boot_gate',
  );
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

  // Cenário 2: Cliente logado + reload -> vai direto para client sem passar pela vitrine
  assert.equal(
    resolveAppBootScreen({
      authBootStatus: 'authenticated',
      role: 'client',
      hasUser: true,
    }),
    'client',
  );

  // Cenário 3: Visitante deslogado -> só após resolver como unauthenticated mostra public_showcase
  assert.equal(
    resolveAppBootScreen({
      authBootStatus: 'unauthenticated',
      role: null,
      hasUser: false,
    }),
    'public_showcase',
  );

  // Cenário 4: Sessão persistida detectada síncronamente e limpa atomicamente no logout/sessão expirada
  const local = new MemoryStorage();
  const session = new MemoryStorage();
  local.setItem(
    'sb-demo-auth-token',
    JSON.stringify({ access_token: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig' }),
  );
  session.setItem('mq_admin_session_token', 'tok_admin_123');
  assert.equal(hasPersistedSessionHint(local, session), true);

  clearPrivateBrowserSessionState(local, session);
  assert.equal(hasPersistedSessionHint(local, session), false);
  assert.equal(local.getItem('sb-demo-auth-token'), null);
  assert.equal(session.getItem('mq_admin_session_token'), null);
});

test('TESTE E: integridade Vercel Hobby <= 12 rotas, SW sem interceptação de fetch e zero permissão administrativa no modal de avaliação', () => {
  const rootDir = process.cwd();
  const apiDir = path.join(rootDir, 'api');
  const directApiRoutes = fs
    .readdirSync(apiDir)
    .filter((entry) => entry.endsWith('.ts') && !entry.startsWith('_'));
  assert.ok(
    directApiRoutes.length <= 12,
    `Limite Vercel Hobby excedido: ${directApiRoutes.length} rotas diretas em /api/*.ts`,
  );

  const swContent = fs.readFileSync(path.join(rootDir, 'src/sw.ts'), 'utf8');
  // Blindagem anti ERR_FAILED: o SW nunca intercepta fetch. Sem Workbox
  // routing/precache, ele limpa todos os caches no activate e assume na
  // hora via skipWaiting no install, preservando push e notificationclick.
  assert.match(swContent, /SW_VERSION = 'mq-safe-2026-12-29-v1'/);
  assert.match(swContent, /addEventListener\('install'[\s\S]*?skipWaiting\(\)/);
  assert.match(swContent, /addEventListener\('activate'[\s\S]*?caches\.keys\(\)/);
  assert.equal(swContent.includes('registerRoute'), false);
  assert.equal(swContent.includes('precacheAndRoute'), false);
  assert.equal(swContent.includes("addEventListener('fetch'"), false);
  assert.equal(swContent.includes('respondWith'), false);
  assert.match(swContent, /addEventListener\('push'/);
  assert.match(swContent, /addEventListener\('notificationclick'/);

  const reviewModalContent = fs.readFileSync(
    path.join(rootDir, 'src/components/client/PostAppointmentReviewModal.tsx'),
    'utf8',
  );
  assert.equal(reviewModalContent.includes('/api/client/loyalty'), false);
  assert.equal(
    reviewModalContent.includes('submitClientAppointmentReview'),
    false,
  );
  assert.match(
    reviewModalContent,
    /Avaliação enviada com sucesso\. Obrigada pelo seu carinho\./,
  );

  const publicReviewsSectionContent = fs.readFileSync(
    path.join(rootDir, 'src/components/catalog/PublicServiceReviewsSection.tsx'),
    'utf8',
  );
  assert.match(publicReviewsSectionContent, /Avaliações das Clientes/);
  assert.match(publicReviewsSectionContent, /Atendimento verificado/);
  assert.match(publicReviewsSectionContent, /Todos os serviços/);
  assert.equal(publicReviewsSectionContent.includes('cpf'), false);
});
