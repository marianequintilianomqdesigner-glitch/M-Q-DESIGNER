import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import {
  formatPortalVisitDateTimeBR,
  formatPortalVisitRelativeLabel,
  formatPortalVisitsCount,
  matchesPortalAccessFilter,
  PORTAL_VISIT_RETURN_INTERVAL_MS,
  resolvePortalVisitDeviceHint,
  resolvePortalVisitPresentation,
  shouldRecordPortalVisitOnReturn,
} from './clientVisits.ts';
import { computeDynamicClosingYears } from './retentionAndClosing.ts';
import {
  BRAZILIAN_HOLIDAY_PRESETS,
  findBrazilianHolidayPreset,
} from '../components/commemorative/brazilianHolidayLibrary.ts';

const WORKSPACE_ROOT = process.cwd();

function readProjectFile(relativePath: string): string {
  return readFileSync(join(WORKSPACE_ROOT, relativePath), 'utf8');
}

// =========================================================================
// TESTE A — FRENTE 1: Visitas e Último Acesso dos Clientes Cadastrados
// =========================================================================
test('TESTE A1: helpers de visitas formatam data pt-BR, contagem e badges corretos (Ativo, Ausente, Inativo, Nunca acessou)', () => {
  const ref = new Date('2026-12-23T14:00:00.000Z');

  // Ativo (<= 15 dias)
  const active = resolvePortalVisitPresentation({
    lastPortalVisitAt: '2026-12-23T12:15:00.000Z',
    portalVisitsCount: 12,
    daysSinceLastVisit: 0,
    inactivityStatus: 'active',
    referenceDate: ref,
  });
  assert.equal(active.status, 'active');
  assert.equal(active.tone, 'emerald');
  assert.equal(active.badgeLabel, 'Ativo');
  assert.equal(active.relativeLabel, 'Hoje');
  assert.equal(active.visitsCountLabel, '12 visitas');
  assert.match(active.formattedDateTime, /^\d{2}\/\d{2}\/\d{4} às \d{2}:\d{2}$/);

  // Atenção (16..30 dias)
  const attention = resolvePortalVisitPresentation({
    lastPortalVisitAt: '2026-12-01T12:00:00.000Z',
    portalVisitsCount: 1,
    daysSinceLastVisit: 22,
    inactivityStatus: 'attention',
    referenceDate: ref,
  });
  assert.equal(attention.status, 'attention');
  assert.equal(attention.tone, 'amber');
  assert.equal(attention.badgeLabel, 'Ausente há 22 dias');
  assert.equal(attention.visitsCountLabel, '1 visita');

  // Inativo (> 30 dias)
  const inactive = resolvePortalVisitPresentation({
    lastPortalVisitAt: '2026-11-10T12:00:00.000Z',
    portalVisitsCount: 3,
    daysSinceLastVisit: 43,
    inactivityStatus: 'inactive',
    referenceDate: ref,
  });
  assert.equal(inactive.status, 'inactive');
  assert.equal(inactive.tone, 'red');
  assert.equal(inactive.badgeLabel, 'Inativo há 43 dias');
  assert.equal(inactive.relativeLabel, 'Há 43 dias');

  // Nunca acessou
  const never = resolvePortalVisitPresentation({
    lastPortalVisitAt: null,
    portalVisitsCount: 0,
    daysSinceLastVisit: null,
    inactivityStatus: 'never_accessed',
    referenceDate: ref,
  });
  assert.equal(never.status, 'never_accessed');
  assert.equal(never.tone, 'neutral');
  assert.equal(never.badgeLabel, 'Nunca acessou');
  assert.equal(never.formattedDateTime, 'Nunca acessou o portal');
  assert.equal(never.visitsCountLabel, '0 visitas');
  assert.equal(formatPortalVisitDateTimeBR(null), 'Nunca acessou o portal');
  assert.equal(formatPortalVisitRelativeLabel(null, false), 'Nunca acessou o portal');
  assert.equal(formatPortalVisitsCount(0), '0 visitas');
});

test('TESTE A2: regra de intervalo > 30 min para visibilitychange, device hint e filtros de acesso ao portal', () => {
  const baseMs = 1_700_000_000_000;
  assert.equal(shouldRecordPortalVisitOnReturn(null, baseMs), true);
  assert.equal(
    shouldRecordPortalVisitOnReturn(baseMs, baseMs + 10 * 60 * 1000),
    false,
  );
  assert.equal(
    shouldRecordPortalVisitOnReturn(
      baseMs,
      baseMs + PORTAL_VISIT_RETURN_INTERVAL_MS,
    ),
    false,
  );
  assert.equal(
    shouldRecordPortalVisitOnReturn(
      baseMs,
      baseMs + PORTAL_VISIT_RETURN_INTERVAL_MS + 1,
    ),
    true,
  );

  assert.equal(
    resolvePortalVisitDeviceHint('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)', 390),
    'mobile',
  );
  assert.equal(
    resolvePortalVisitDeviceHint('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 1440),
    'desktop',
  );

  const clientActive = {
    lastPortalVisitAt: '2026-12-23T12:00:00.000Z',
    daysSinceLastVisit: 2,
    inactivityStatus: 'active',
  };
  const clientInactive = {
    lastPortalVisitAt: '2026-11-01T12:00:00.000Z',
    daysSinceLastVisit: 50,
    inactivityStatus: 'inactive',
  };
  const clientNever = {
    lastPortalVisitAt: null,
    daysSinceLastVisit: null,
    inactivityStatus: 'never_accessed',
  };

  assert.equal(matchesPortalAccessFilter(clientActive, 'active'), true);
  assert.equal(matchesPortalAccessFilter(clientActive, 'inactive'), false);
  assert.equal(matchesPortalAccessFilter(clientInactive, 'inactive'), true);
  assert.equal(matchesPortalAccessFilter(clientNever, 'never_accessed'), true);
  assert.equal(matchesPortalAccessFilter(clientNever, 'active'), false);
});

test('TESTE A3: App.tsx chama client_record_portal_visit sem await bloqueante e AdminCrmView/financeService consomem admin_list_clients_with_visits_fast', () => {
  const appSource = readProjectFile('src/App.tsx');
  assert.match(appSource, /client_record_portal_visit/);
  assert.match(appSource, /visibilitychange/);
  assert.match(appSource, /shouldRecordPortalVisitOnReturn/);
  assert.doesNotMatch(
    appSource,
    /await\s+client\.rpc\(\s*['"]client_record_portal_visit['"]/,
    'client_record_portal_visit nunca deve usar await bloqueante no boot',
  );

  const financeSource = readProjectFile('src/services/financeService.ts');
  assert.match(financeSource, /admin_list_clients_with_visits_fast/);

  const crmSource = readProjectFile('src/components/admin/AdminCrmView.tsx');
  assert.match(crmSource, /crm-portal-access-filter/);
  assert.match(crmSource, /crm-drawer-portal-visits/);
  assert.match(crmSource, /Nunca acessaram/);
});

// =========================================================================
// TESTE B — FRENTE 2: Fechamento Mensal com Anos Dinâmicos (2028+ automático)
// =========================================================================
test('TESTE B1: computeDynamicClosingYears libera ano seguinte a partir de setembro (Ago/2027 -> 2027, Out/2027 -> 2028, Nov/2028 -> 2029)', () => {
  // Agosto/2027 -> máximo 2027
  const aug2027 = computeDynamicClosingYears(
    undefined,
    2025,
    new Date('2027-08-15T12:00:00.000Z'),
  );
  assert.deepEqual(aug2027, [2027, 2026, 2025]);

  // Outubro/2027 -> libera 2028 automaticamente!
  const oct2027 = computeDynamicClosingYears(
    undefined,
    2025,
    new Date('2027-10-10T12:00:00.000Z'),
  );
  assert.deepEqual(oct2027, [2028, 2027, 2026, 2025]);

  // Novembro/2028 -> libera 2029 automaticamente!
  const nov2028 = computeDynamicClosingYears(
    undefined,
    2025,
    new Date('2028-11-05T12:00:00.000Z'),
  );
  assert.deepEqual(nov2028, [2029, 2028, 2027, 2026, 2025]);

  // Preserva ano histórico retornado pelo servidor (ex.: 2024)
  const withHistory = computeDynamicClosingYears(
    [2024, 2025],
    2024,
    new Date('2027-09-01T12:00:00.000Z'),
  );
  assert.deepEqual(withHistory, [2028, 2027, 2026, 2025, 2024]);
});

test('TESTE B2: AdminMonthlyClosingPanel e studioRetentionService não têm array fixo terminando em 2027', () => {
  const closingSource = readProjectFile(
    'src/components/admin/AdminMonthlyClosingPanel.tsx',
  );
  assert.doesNotMatch(closingSource, /2027/);
  assert.match(closingSource, /computeDynamicClosingYears/);
  assert.match(closingSource, /fetchAdminAvailableClosingYears/);

  const retentionSource = readProjectFile(
    'src/services/studioRetentionService.ts',
  );
  assert.doesNotMatch(retentionSource, /\[2025,\s*2026,\s*2027\]/);
  assert.match(retentionSource, /admin_get_available_closing_years/);
});

// =========================================================================
// TESTE C — FRENTES 3 e 4: 18 Apresentações do Brasil + Central Admin + Modal Cliente
// =========================================================================
test('TESTE C1: brazilianHolidayLibrary contém exatamente as 18 apresentações oficiais do Brasil com IDs exatos', () => {
  assert.equal(BRAZILIAN_HOLIDAY_PRESETS.length, 18);

  const expectedIds = [
    'natal_ano_novo_gala',
    'natal_ouro_neve',
    'ano_novo_fogos_dourados',
    'carnaval_brilho',
    'dia_da_mulher_luxo',
    'dia_do_consumidor_vip',
    'pascoa_encanto',
    'dia_das_maes_carinho',
    'dia_dos_namorados_romance',
    'festa_junina_luzes',
    'dia_dos_pais_elegante',
    'dia_da_cliente_vip',
    'outubro_rosa_cuidado',
    'dia_das_criancas_alegria',
    'novembro_azul_saude',
    'black_friday_gold',
    'consciencia_negra_respeito',
    'especial_estudio_gold',
  ];

  const actualIds = BRAZILIAN_HOLIDAY_PRESETS.map((p) => p.id);
  assert.deepEqual(actualIds, expectedIds);

  for (const preset of BRAZILIAN_HOLIDAY_PRESETS) {
    assert.ok(preset.name.length > 3);
    assert.ok(preset.defaultTitle.length > 5);
    assert.ok(preset.defaultMessage.length > 20);
    assert.equal(
      findBrazilianHolidayPreset(preset.id).id,
      preset.id,
      `Lookup por ID falhou para ${preset.id}`,
    );
    // Zero " & " nos textos visíveis
    assert.equal(preset.name.includes(' & '), false);
    assert.equal(preset.defaultTitle.includes(' & '), false);
    assert.equal(preset.defaultMessage.includes(' & '), false);
  }
});

test('TESTE C2: Central Admin possui galeria de 18 datas, upload MP4/WebM, fallback biblioteca, preview como cliente e zero window.confirm', () => {
  const adminCenter = readProjectFile(
    'src/components/admin/CommemorativeDatesCenter.tsx',
  );
  assert.match(adminCenter, /Trocar apresentação \/ Abrir Biblioteca do Brasil/);
  assert.match(adminCenter, /Enviar meu próprio vídeo \(MP4 ou WebM até 15 MB\)/);
  assert.match(adminCenter, /Voltar para vídeo da biblioteca/);
  assert.match(adminCenter, /Pré-visualizar como cliente/);
  assert.match(
    adminCenter,
    /Exibir novamente para clientes que já dispensaram esta data/,
  );
  assert.doesNotMatch(adminCenter, /window\.(confirm|alert|open)/);

  const settingsHub = readProjectFile(
    'src/components/admin/AdminSettingsHub.tsx',
  );
  assert.match(settingsHub, /Datas Comemorativas/);
  assert.match(settingsHub, /CommemorativeDatesCenter/);
  assert.match(settingsHub, /settings_team/);
});

test('TESTE C3: CommemorativePresentationModal respeita isolamento (nunca Admin, nunca booting, nunca empilha com ClientPendencyModal) e fluxo Não ver novamente', () => {
  const modalSource = readProjectFile(
    'src/components/client/CommemorativePresentationModal.tsx',
  );
  assert.match(modalSource, /Não ver novamente/);
  assert.match(modalSource, /Fechar e não ver novamente/);
  assert.match(modalSource, /blockedByPendencyModal/);
  assert.match(modalSource, /dismissCommemorativeCampaign/);
  assert.match(modalSource, /CommemorativeVideoStage/);

  const serviceSource = readProjectFile('src/services/commemorativeService.ts');
  assert.match(serviceSource, /client_get_active_commemorative_campaign/);
  assert.match(serviceSource, /client_dismiss_commemorative_campaign/);
  assert.match(serviceSource, /commemorative_campaign/);
  assert.match(serviceSource, /invalidateSmartCache/);
  assert.match(serviceSource, /commemorative-videos/);

  const appSource = readProjectFile('src/App.tsx');
  assert.match(appSource, /<CommemorativePresentationModal/);
  assert.match(appSource, /blockedByPendencyModal=\{clientPendenciesModal\.modalOpen\}/);
});

// =========================================================================
// TESTE D — Integridade Geral (Vercel Hobby <= 12 rotas e Zero " & " nos novos arquivos)
// =========================================================================
test('TESTE D: Vercel Hobby <= 12 rotas em /api/*.ts e zero " & " em copy visível dos novos arquivos', () => {
  const apiEntries = readdirSync(join(WORKSPACE_ROOT, 'api')).filter((name) =>
    name.endsWith('.ts'),
  );
  assert.ok(
    apiEntries.length <= 12,
    `Vercel Hobby permite <= 12 rotas diretas em /api/*.ts, encontrado: ${apiEntries.length}`,
  );

  const checkedFiles = [
    'src/components/commemorative/brazilianHolidayLibrary.ts',
    'src/components/commemorative/CommemorativeVideoStage.tsx',
    'src/components/admin/CommemorativeDatesCenter.tsx',
    'src/components/client/CommemorativePresentationModal.tsx',
    'src/utils/clientVisits.ts',
  ];
  for (const rel of checkedFiles) {
    const content = readProjectFile(rel);
    assert.equal(
      content.includes(' & '),
      false,
      `Encontrado " & " proibido em ${rel}`,
    );
  }
});
