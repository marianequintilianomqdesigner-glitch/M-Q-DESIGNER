import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_BACKUP_MODULE_IDS,
  BACKUP_MODULES,
  canRestoreVaultSnapshot,
  computeAllModuleRecordCounts,
  computeModuleRecordCount,
  expandWithModuleDependencies,
  formatBackupFileSize,
  getBackupOriginMeta,
  getIntegrityFailureMessage,
  getSmartCacheKeysForBackupModules,
  isRestoreConfirmationValid,
  parseBackupApiError,
  resolveModuleDependencies,
  sanitizeNoAmpersand,
  validateBackupScheduleDraft,
} from './backupHelpers';

test('todos os 6 módulos oficiais existem sem o símbolo "&" em rótulos ou descrições', () => {
  assert.equal(BACKUP_MODULES.length, 6);
  assert.deepEqual(
    BACKUP_MODULES.map((m) => m.id),
    [...ALL_BACKUP_MODULE_IDS],
  );
  for (const mod of BACKUP_MODULES) {
    assert.equal(mod.label.includes('&'), false, `Rótulo contém &: ${mod.label}`);
    assert.equal(
      mod.description.includes('&'),
      false,
      `Descrição contém &: ${mod.description}`,
    );
    assert.ok(mod.tables.length > 0);
  }
});

test('computeModuleRecordCount soma corretamente as tabelas de cada módulo', () => {
  const counts = {
    profiles: 12,
    pre_registered_clients: 8,
    appointments: 45,
    admin_pendencies: 3,
    payments: 40,
    cash_transactions: 15,
    services: 9,
  };

  assert.equal(computeModuleRecordCount('clients_prereg', counts), 20);
  assert.equal(computeModuleRecordCount('appointments_pendencies', counts), 48);
  assert.equal(computeModuleRecordCount('finance_cash', counts), 55);
  assert.equal(computeModuleRecordCount('services_loyalty', counts), 9);

  const all = computeAllModuleRecordCounts(counts);
  assert.equal(all.clients_prereg, 20);
  assert.equal(all.appointments_pendencies, 48);
  assert.equal(all.finance_cash, 55);
  assert.equal(all.settings_showcase, 0);
});

test('resolveModuleDependencies detecta dependências ausentes e expandWithModuleDependencies resolve transitivamente', () => {
  const financeOnly = resolveModuleDependencies(['finance_cash']);
  assert.equal(financeOnly.warnings.length, 1);
  assert.deepEqual(financeOnly.missingUnique, ['appointments_pendencies']);

  const expanded = expandWithModuleDependencies(['finance_cash']);
  assert.ok(expanded.includes('finance_cash'));
  assert.ok(expanded.includes('appointments_pendencies'));
  assert.ok(expanded.includes('clients_prereg'));
  assert.ok(expanded.includes('services_loyalty'));

  const full = resolveModuleDependencies(ALL_BACKUP_MODULE_IDS);
  assert.equal(full.warnings.length, 0);
  assert.equal(full.missingUnique.length, 0);
});

test('getSmartCacheKeysForBackupModules retorna domínios corretos incluindo showcase_services', () => {
  const keys = getSmartCacheKeysForBackupModules([
    'clients_prereg',
    'appointments_pendencies',
    'finance_cash',
    'services_loyalty',
  ]);
  assert.ok(keys.includes('clients'));
  assert.ok(keys.includes('pre_registered_clients'));
  assert.ok(keys.includes('appointments'));
  assert.ok(keys.includes('admin:agenda'));
  assert.ok(keys.includes('cash'));
  assert.ok(keys.includes('pendencies'));
  assert.ok(keys.includes('dashboard'));
  assert.ok(keys.includes('showcase_services'));
});

test('canRestoreVaultSnapshot libera apenas snapshots reconhecidos com checksum e HMAC válidos', () => {
  assert.equal(
    canRestoreVaultSnapshot({
      recognized: true,
      hmac_signature_valid: true,
      checksum_valid: true,
    }),
    true,
  );
  assert.equal(
    canRestoreVaultSnapshot({
      recognized: false,
      hmac_signature_valid: false,
      checksum_valid: false,
    }),
    false,
  );
  assert.equal(
    canRestoreVaultSnapshot({
      recognized: true,
      hmac_signature_valid: false,
      checksum_valid: true,
    }),
    false,
  );
  assert.equal(canRestoreVaultSnapshot(null), false);
});

test('isRestoreConfirmationValid exige exatamente RESTAURAR', () => {
  assert.equal(isRestoreConfirmationValid('RESTAURAR'), true);
  assert.equal(isRestoreConfirmationValid('  RESTAURAR  '), true);
  assert.equal(isRestoreConfirmationValid('restaurar'), false);
  assert.equal(isRestoreConfirmationValid('RESTAURA'), false);
  assert.equal(isRestoreConfirmationValid(''), false);
});

test('validateBackupScheduleDraft valida frequência, horário, dias e retenção', () => {
  assert.equal(
    validateBackupScheduleDraft({
      enabled: true,
      frequency: 'daily',
      scheduled_time: '03:00',
      timezone: 'America/Porto_Velho',
      day_of_week: 0,
      day_of_month: 1,
      retention_count: 15,
    }).ok,
    true,
  );

  assert.equal(
    validateBackupScheduleDraft({
      enabled: true,
      frequency: 'weekly',
      scheduled_time: '25:99',
      timezone: 'America/Porto_Velho',
      day_of_week: 1,
      day_of_month: 1,
      retention_count: 15,
    }).ok,
    false,
  );

  assert.equal(
    validateBackupScheduleDraft({
      enabled: true,
      frequency: 'monthly',
      scheduled_time: '04:30',
      timezone: 'America/Porto_Velho',
      day_of_week: 0,
      day_of_month: 31,
      retention_count: 15,
    }).ok,
    false,
  );

  assert.equal(
    validateBackupScheduleDraft({
      enabled: true,
      frequency: 'daily',
      scheduled_time: '04:30',
      timezone: 'America/Porto_Velho',
      day_of_week: 0,
      day_of_month: 1,
      retention_count: 2,
    }).ok,
    false,
  );
});

test('formatação de tamanho, origens (incluindo imported), mensagens sem Google Drive e sem "&"', () => {
  assert.equal(formatBackupFileSize(512), '512 B');
  assert.match(formatBackupFileSize(102_400), /100,0 KB/);
  assert.match(formatBackupFileSize(2 * 1024 * 1024), /2,00 MB/);

  assert.equal(getBackupOriginMeta('manual').label, 'Manual');
  assert.equal(getBackupOriginMeta('scheduled').label, 'Automático');
  assert.equal(getBackupOriginMeta('pre_restore').label, 'Pré-restauração');
  assert.equal(getBackupOriginMeta('imported').label, 'Importado');
  assert.equal(getBackupOriginMeta('imported').tone, 'sky');

  const downloadErr = getIntegrityFailureMessage('download_failed');
  assert.match(downloadErr, /Cofre Supabase/i);
  assert.equal(/drive/i.test(downloadErr), false);

  assert.equal(sanitizeNoAmpersand('Backup & Restauração'), 'Backup e Restauração');
  assert.equal(
    parseBackupApiError(500, { error: 'Erro no Cofre & Banco' }, 'Falha'),
    'Erro no Cofre e Banco',
  );
});
