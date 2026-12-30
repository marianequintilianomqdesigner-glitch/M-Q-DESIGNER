import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  buildActivePendenciesBannerData,
  isCopyrightContractPendency,
  normalizePendencyRow,
  summarizeAdminPendencies,
} from './adminPendencies.js';
import {
  canViewCopyrightContract,
  COPYRIGHT_CONTRACT_CACHE_INVALIDATION_KEYS,
  COPYRIGHT_CONTRACT_CLAUSES,
  COPYRIGHT_CONTRACT_CODE,
  COPYRIGHT_CONTRACT_DEVELOPER_USER_ID,
  COPYRIGHT_CONTRACT_OWNER_USER_ID,
  normalizeCopyrightContractPayload,
  removeCopyrightPendencyFromSummary,
  resolveCopyrightContractPartyForUser,
  sortPendenciesWithCopyrightFirst,
} from './copyrightContract.js';
import { computeStalePendencyIds } from './pendencyReconciliation.js';

const ROOT = process.cwd();

function readProjectFile(relativePath: string): string {
  return readFileSync(join(ROOT, relativePath), 'utf8');
}

function buildMockSyncRpcPayload(options: {
  readonly targetParty: 'owner' | 'developer';
  readonly snoozed?: boolean;
}) {
  const snoozedUntil = options.snoozed
    ? new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
    : null;
  const contractRow = {
    id: `copyright-contract-${options.targetParty}-0001`,
    pendency_type: 'copyright_contract_signature',
    category: 'copyright_contract',
    status: options.snoozed ? 'snoozed' : 'open',
    contract_id: '11111111-2222-3333-4444-555555555555',
    contract_code: COPYRIGHT_CONTRACT_CODE,
    target_party: options.targetParty,
    title: 'Assinatura pendente - Contrato de Direitos Autorais',
    reason:
      'Seu Contrato de Direitos Autorais do sistema (CRT-MQ-2026-0001) ainda aguarda sua assinatura eletrônica obrigatória.',
    action_label: 'Ir para assinatura',
    action_route: 'settings:copyright_contract:sign',
    can_dismiss: false,
    is_snoozed: Boolean(options.snoozed),
    should_show_modal: !options.snoozed,
    snoozed_until: snoozedUntil,
    created_at: '2026-12-23T15:00:00Z',
  };

  const appointmentRow = {
    id: '22222222-3333-4444-5555-666666666666',
    pendency_type: 'unresolved_past_appointment',
    status: 'open',
    title: 'Atendimento passado sem conclusão',
    notes: 'Confirme se o atendimento foi concluído.',
    appointment_id: '33333333-4444-5555-6666-777777777777',
    client_name: 'Camila Ferreira',
    service_name: 'Alongamento em Gel',
    scheduled_date: '2026-12-23',
    start_time: '09:00',
    end_time: '11:00',
    total_price: 180,
    amount_paid: 0,
    amount_pending: 180,
    created_at: '2026-12-23T12:00:00Z',
  };

  return {
    items: [appointmentRow, contractRow],
    modal_items: options.snoozed ? [appointmentRow] : [appointmentRow, contractRow],
    open_count: 2,
    modal_count: options.snoozed ? 1 : 2,
  };
}

// ============================================================================
// TESTE A — Pendência no Modal, na aba Pendências e redirecionamento para assinatura
// ============================================================================
test('Teste A.1: sync_and_list_admin_pendencies() com copyright_contract_signature para Mariane (owner) e Weslei (developer) posiciona o card no topo e preserva reason/contractCode/canDismiss=false', () => {
  for (const party of ['owner', 'developer'] as const) {
    const rpc = buildMockSyncRpcPayload({ targetParty: party });
    const normalizedAll = sortPendenciesWithCopyrightFirst(
      rpc.items.map((row) => normalizePendencyRow(row)),
    );
    const normalizedModal = sortPendenciesWithCopyrightFirst(
      rpc.modal_items.map((row) => normalizePendencyRow(row)),
    );
    const summary = summarizeAdminPendencies(normalizedAll, {
      modalItemsOverride: normalizedModal,
      openCountOverride: rpc.open_count,
      modalCountOverride: rpc.modal_count,
    });

    assert.equal(summary.allPendencies.length, 2);
    assert.equal(
      summary.allPendencies[0].pendencyType,
      'copyright_contract_signature',
      `Card de contrato deve aparecer no topo para ${party}`,
    );
    assert.equal(
      summary.modalItems?.[0]?.pendencyType,
      'copyright_contract_signature',
      `Card de contrato deve aparecer no topo do modal para ${party}`,
    );
    assert.equal(isCopyrightContractPendency(summary.allPendencies[0].pendencyType), true);
    assert.equal(summary.allPendencies[0].contractCode, COPYRIGHT_CONTRACT_CODE);
    assert.equal(summary.allPendencies[0].targetParty, party);
    assert.equal(summary.allPendencies[0].canDismiss, false);
    assert.equal(summary.allPendencies[0].actionLabel, 'Ir para assinatura');
    assert.equal(
      summary.allPendencies[0].actionRoute,
      'settings:copyright_contract:sign',
    );
    assert.ok(
      (summary.allPendencies[0].reason ?? '').includes('CRT-MQ-2026-0001'),
    );

    const banner = buildActivePendenciesBannerData(summary, summary.totalOpen);
    assert.equal(banner.copyrightContractCount, 1);
    assert.ok(
      banner.summaryChips.some((label) =>
        label.includes('assinatura obrigatória de contrato'),
      ),
    );
  }
});

test('Teste A.2: Modal de Pendências e Aba Pendências renderizam card exclusivo de Direitos Autorais sem botões de pagamento/dispensa e redirecionam direto para Configurações > Direitos Autorais com autoOpenSignModal', () => {
  const modalSrc = readProjectFile('src/components/AdminPendenciesModal.tsx');
  const cashFlowSrc = readProjectFile('src/components/admin/AdminCashFlowView.tsx');
  const settingsHubSrc = readProjectFile('src/components/admin/AdminSettingsHub.tsx');
  const contractTabSrc = readProjectFile('src/components/admin/CopyrightContractTab.tsx');
  const appSrc = readProjectFile('src/App.tsx');
  const portalSrc = readProjectFile('src/components/admin/AdminPortalApp.tsx');

  // Frente 1 — Modal
  assert.ok(modalSrc.includes('isCopyrightContractPendency(item.pendencyType)'));
  assert.ok(modalSrc.includes('Assinatura Obrigatória'));
  assert.ok(modalSrc.includes('Pendente até assinatura'));
  assert.ok(modalSrc.includes('pendency-card-copyright_contract_signature'));
  assert.ok(modalSrc.includes('triggerCopyrightNavigation(true)'));

  // Frente 2 — Aba Pendências
  assert.ok(cashFlowSrc.includes('isCopyrightContractPendency(item.pendencyType)'));
  assert.ok(cashFlowSrc.includes('sortPendenciesWithCopyrightFirst'));
  assert.ok(cashFlowSrc.includes('Visualizar contrato'));
  assert.ok(cashFlowSrc.includes('Lembrete adiado por 24h'));
  assert.ok(cashFlowSrc.includes('autoOpenSignModal: true'));
  assert.ok(cashFlowSrc.includes('autoOpenSignModal: false'));

  // Frente 3 — Configurações > Direitos Autorais + autoOpenSignModal
  assert.ok(settingsHubSrc.includes("'direitos_autorais'"));
  assert.ok(settingsHubSrc.includes('Direitos Autorais'));
  assert.ok(settingsHubSrc.includes('canViewCopyrightContract(user)'));
  assert.ok(contractTabSrc.includes('autoOpenSignModal'));
  assert.ok(contractTabSrc.includes('SignaturePadModal'));
  assert.ok(contractTabSrc.includes('drawOfficialPdfBrandLogo'));
  assert.ok(contractTabSrc.includes('!contract?.bothSigned'));
  assert.equal(COPYRIGHT_CONTRACT_CLAUSES.length, 11);

  // Redirecionamento direto sem snooze em App.tsx e AdminPortalApp.tsx
  assert.ok(appSrc.includes("setPendingSettingsTab('direitos_autorais')"));
  assert.ok(appSrc.includes('preservePendingAlert: true'));
  assert.ok(portalSrc.includes("setPendingSettingsTab('direitos_autorais')"));
  assert.ok(portalSrc.includes('preservePendingAlert: true'));
});

test('Teste A.3: computeStalePendencyIds nunca marca copyright_contract_signature como stale ou encerra indevidamente', () => {
  const pendenciesServiceSrc = readProjectFile('src/services/pendenciesService.ts');
  assert.ok(
    pendenciesServiceSrc.includes(
      "p.pendencyType !== 'copyright_contract_signature'",
    ),
  );

  const staleIds = computeStalePendencyIds({
    pendencies: [
      {
        id: 'copy-1',
        pendency_type: 'copyright_contract_signature',
        status: 'open',
        appointment_id: null,
        payment_id: null,
        renewal_request_id: null,
        due_date: null,
      },
    ],
    appointmentsById: new Map(),
    paymentsById: new Map(),
    todayIso: '2026-12-26',
    nowTimeHHMM: '18:00',
  });
  assert.deepEqual(staleIds, []);
});

// ============================================================================
// TESTE B — Pós-assinatura imediata + Invalidação de cache + "Resolver depois" (24h)
// ============================================================================
test('Teste B.1: Assinatura conclui e remove copyright_contract_signature imediatamente do resumo decrementando totalOpen e visibleNowCount', () => {
  const rpc = buildMockSyncRpcPayload({ targetParty: 'owner' });
  const summary = summarizeAdminPendencies(
    sortPendenciesWithCopyrightFirst(rpc.items.map((r) => normalizePendencyRow(r))),
    {
      modalItemsOverride: sortPendenciesWithCopyrightFirst(
        rpc.modal_items.map((r) => normalizePendencyRow(r)),
      ),
      openCountOverride: 2,
      modalCountOverride: 2,
    },
  );

  assert.equal(summary.totalOpen, 2);
  assert.equal(summary.visibleNowCount, 2);

  const afterSign = removeCopyrightPendencyFromSummary(summary);
  assert.ok(afterSign);
  assert.equal(afterSign.allPendencies.length, 1);
  assert.equal(afterSign.modalItems?.length, 1);
  assert.equal(afterSign.totalOpen, 1);
  assert.equal(afterSign.visibleNowCount, 1);
  assert.equal(
    afterSign.allPendencies.some(
      (item) => item.pendencyType === 'copyright_contract_signature',
    ),
    false,
  );
});

test('Teste B.2: Chaves obrigatórias de invalidação pós-assinatura e contrato normalizado com PDF bloqueado até ambas assinarem', () => {
  assert.deepEqual([...COPYRIGHT_CONTRACT_CACHE_INVALIDATION_KEYS], [
    'copyright_contract',
    'pendencies',
    'admin_pendencies',
    'boot',
  ]);

  const serviceSrc = readProjectFile('src/services/copyrightContractService.ts');
  assert.ok(serviceSrc.includes("client.rpc('admin_get_copyright_contract')"));
  assert.ok(serviceSrc.includes("'/api/admin/copyright'"));
  assert.ok(serviceSrc.includes("'copyright_contract_sign'"));
  assert.ok(serviceSrc.includes('COPYRIGHT_CONTRACT_CACHE_INVALIDATION_KEYS'));

  const onlyOwnerSigned = normalizeCopyrightContractPayload(
    {
      contract_id: 'c-1',
      contract_code: COPYRIGHT_CONTRACT_CODE,
      party: 'owner',
      owner_signed_at: '2026-12-26T18:00:00Z',
      owner_signature_data_url: 'data:image/png;base64,AAAA-assinatura-completa',
      owner_signature_hash_sha256:
        'a14f90c2b7e158d3c94a62e0f8135b4c7d2e901a3b5c7d9e1f2a4b6c8d0e2f4a',
      developer_signed_at: null,
      viewer_pending: false,
    },
    'owner',
  );
  assert.equal(onlyOwnerSigned.canSignNow, false);
  assert.equal(onlyOwnerSigned.ownerNeedsSignatureCompletion, false);
  assert.equal(onlyOwnerSigned.bothSigned, false);

  const bothSigned = normalizeCopyrightContractPayload(
    {
      contract_id: 'c-1',
      contract_code: COPYRIGHT_CONTRACT_CODE,
      party: 'developer',
      owner_signed_at: '2026-12-26T18:00:00Z',
      owner_signature_data_url: 'data:image/png;base64,AAAA-assinatura-completa',
      owner_signature_hash_sha256:
        'a14f90c2b7e158d3c94a62e0f8135b4c7d2e901a3b5c7d9e1f2a4b6c8d0e2f4a',
      developer_signed_at: '2026-12-26T18:05:00Z',
      developer_signature_data_url: 'data:image/png;base64,BBBB-assinatura-completa',
      developer_signature_hash_sha256:
        'f72e41b9c8a063d5e12b74c9a3085f6d1e4a8b2c9d0f3a5b7c1e2d4f6a8b0c2e',
      viewer_pending: false,
    },
    'developer',
  );
  assert.equal(bothSigned.canSignNow, false);
  assert.equal(bothSigned.developerNeedsSignatureCompletion, false);
  assert.equal(bothSigned.bothSigned, true);

  // Assinatura registrada sem imagem grafica ou selo exige conclusao unica
  const developerIncomplete = normalizeCopyrightContractPayload(
    {
      contract_id: 'c-1',
      contract_code: COPYRIGHT_CONTRACT_CODE,
      party: 'developer',
      owner_signed_at: '2026-12-26T18:00:00Z',
      owner_signature_data_url: 'data:image/png;base64,AAAA-assinatura-completa',
      owner_signature_hash_sha256:
        'a14f90c2b7e158d3c94a62e0f8135b4c7d2e901a3b5c7d9e1f2a4b6c8d0e2f4a',
      developer_signed_at: '2026-12-26T18:05:00Z',
      developer_signature_data_url: null,
      developer_signature_hash_sha256: null,
      viewer_pending: false,
    },
    'developer',
  );
  assert.equal(developerIncomplete.developerNeedsSignatureCompletion, true);
  assert.equal(developerIncomplete.canSignNow, true);
  assert.equal(developerIncomplete.viewerPending, true);
});

test('Teste B.3: Resolver depois (24h) usa admin_snooze_pendencies_24h e mantém card visível na aba Pendências com estado snoozed', () => {
  const rpcSnoozed = buildMockSyncRpcPayload({
    targetParty: 'developer',
    snoozed: true,
  });
  const summary = summarizeAdminPendencies(
    sortPendenciesWithCopyrightFirst(
      rpcSnoozed.items.map((r) => normalizePendencyRow(r)),
    ),
    {
      modalItemsOverride: sortPendenciesWithCopyrightFirst(
        rpcSnoozed.modal_items.map((r) => normalizePendencyRow(r)),
      ),
      openCountOverride: rpcSnoozed.open_count,
      modalCountOverride: rpcSnoozed.modal_count,
    },
  );

  // Sai do modal automático (modalItems não tem o contrato)
  assert.equal(
    (summary.modalItems ?? []).some(
      (item) => item.pendencyType === 'copyright_contract_signature',
    ),
    false,
  );
  // Continua visível na aba Pendências (allPendencies mantém no topo como snoozed)
  assert.equal(
    summary.allPendencies[0]?.pendencyType,
    'copyright_contract_signature',
  );
  assert.equal(summary.allPendencies[0]?.status, 'snoozed');

  const pendenciesServiceSrc = readProjectFile('src/services/pendenciesService.ts');
  assert.ok(pendenciesServiceSrc.includes("'admin_snooze_pendencies_24h'"));
});

// ============================================================================
// TESTE C — Isolamento Absoluto (Clientes / Outros Admins), Rotas /api <= 12 e Zero "&"
// ============================================================================
test('Teste C.1: Isolamento estrito — apenas Mariane (owner) e Weslei (developer ativo) enxergam o contrato; clientes e outros admins são bloqueados', () => {
  // Mariane (Proprietária)
  assert.equal(
    resolveCopyrightContractPartyForUser({
      id: COPYRIGHT_CONTRACT_OWNER_USER_ID,
      role: 'owner',
    }),
    'owner',
  );
  assert.equal(
    canViewCopyrightContract({
      id: COPYRIGHT_CONTRACT_OWNER_USER_ID,
      role: 'owner',
    }),
    true,
  );

  // Weslei (Desenvolvedor ativo)
  assert.equal(
    resolveCopyrightContractPartyForUser({
      id: COPYRIGHT_CONTRACT_DEVELOPER_USER_ID,
      role: 'admin',
      isActive: true,
      accountStatus: 'active',
    }),
    'developer',
  );

  // Weslei desativado/suspenso -> bloqueado
  assert.equal(
    canViewCopyrightContract({
      id: COPYRIGHT_CONTRACT_DEVELOPER_USER_ID,
      role: 'admin',
      isActive: false,
    }),
    false,
  );

  // Outro admin convidado -> bloqueado
  assert.equal(
    canViewCopyrightContract({
      id: '99999999-8888-7777-6666-555555555555',
      role: 'admin',
      isActive: true,
    }),
    false,
  );

  // Cliente comum (mesmo se tivesse qualquer ID) -> bloqueado
  assert.equal(
    canViewCopyrightContract({
      id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      role: 'client',
    }),
    false,
  );
  assert.equal(
    canViewCopyrightContract({
      id: COPYRIGHT_CONTRACT_OWNER_USER_ID,
      role: 'client',
    }),
    false,
  );
  assert.equal(canViewCopyrightContract(null), false);
});

test('Teste C.2: Telas de pendências do Cliente possuem ZERO referência a copyright_contract_signature ou Direitos Autorais', () => {
  const clientModalSrc = readProjectFile(
    'src/components/client/ClientPendencyModal.tsx',
  );
  const clientPageSrc = readProjectFile('src/pages/ClientPendenciesPage.tsx');

  for (const forbidden of [
    'copyright_contract',
    'CRT-MQ-2026-0001',
    'Direitos Autorais',
    'direitos_autorais',
  ]) {
    assert.equal(
      clientModalSrc.includes(forbidden),
      false,
      `ClientPendencyModal não pode conter ${forbidden}`,
    );
    assert.equal(
      clientPageSrc.includes(forbidden),
      false,
      `ClientPendenciesPage não pode conter ${forbidden}`,
    );
  }
});

test('Teste C.3: Limite Vercel Hobby (<= 12 rotas diretas em /api/*.ts) e ZERO símbolo "&" nos textos visíveis do contrato', () => {
  const apiEntries = readdirSync(join(ROOT, 'api')).filter((name) =>
    name.endsWith('.ts'),
  );
  assert.ok(
    apiEntries.length <= 12,
    `Esperado <= 12 rotas diretas em /api/*.ts, encontrado ${apiEntries.length}: ${apiEntries.join(', ')}`,
  );

  for (const clause of COPYRIGHT_CONTRACT_CLAUSES) {
    assert.equal(
      clause.title.includes('&'),
      false,
      `Cláusula ${clause.number} contém "&" no título`,
    );
    assert.equal(
      clause.body.includes('&'),
      false,
      `Cláusula ${clause.number} contém "&" no corpo`,
    );
  }

  for (const relPath of [
    'src/components/admin/SignaturePadModal.tsx',
    'src/components/admin/CopyrightContractTab.tsx',
  ]) {
    const content = readProjectFile(relPath);
    assert.equal(
      content.includes(' & '),
      false,
      `${relPath} não pode conter " & " em textos visíveis`,
    );
  }
});
