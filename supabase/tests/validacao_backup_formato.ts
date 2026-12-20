/**
 * Validação do formato proprietário .mqbackup (executar com: npx tsx supabase/tests/validacao_backup_formato.ts)
 * PT-F1: envelope válido passa na validação estrita;
 * PT-F2: dados adulterados quebram o checksum (nunca restaurável);
 * PT-F3: assinatura adulterada é rejeitada;
 * PT-F4: arquivo estranho (magic alheio) é ignorado/marcado não reconhecido;
 * PT-F5: nome de arquivo canônico MQ_BACKUP_YYYY-MM-DD_HH-mm-ss_<origem>.mqbackup.
 */

process.env.BACKUP_SIGNING_SECRET =
  process.env.BACKUP_SIGNING_SECRET || 'segredo-teste-validacao-nao-producao';

import {
  buildBackupEnvelope,
  buildBackupFileName,
  serializeBackupFile,
  validateBackupEnvelopeText,
} from '../../api/_modules/backup/backupFormat.ts';

function assert(condition: boolean, label: string): void {
  if (!condition) {
    console.error(`FALHOU: ${label}`);
    process.exitCode = 1;
    throw new Error(label);
  }
  console.log(`OK: ${label}`);
}

const snapshot = {
  format_version: 1,
  modules_included: ['clients_prereg', 'finance_cash'],
  record_counts: { profiles: 2, payments: 1 },
  total_records: 3,
  data: {
    profiles: [
      { id: 'a1', full_name: 'Mariane Quintiliano', role: 'owner' },
      { id: 'b2', full_name: 'Cliente Teste', role: 'client' },
    ],
    payments: [{ id: 'c3', amount_paid: 80 }],
  },
};

// PT-F1
const envelope = buildBackupEnvelope({
  snapshot,
  origin: 'manual',
  createdByEmail: 'marianequintilianomqdesigner@gmail.com',
});
const text = serializeBackupFile(envelope);
const valid = validateBackupEnvelopeText(text);
assert(valid.ok, 'PT-F1 envelope válido reconhecido');
assert(
  valid.ok && valid.envelope.total_records === 3,
  'PT-F1 contagem total correta',
);

// PT-F2
const tamperedData = text.replace('"Mariane Quintiliano"', '"HACKER"');
const tampered = validateBackupEnvelopeText(tamperedData);
assert(
  !tampered.ok && tampered.code === 'checksum_mismatch',
  'PT-F2 dados adulterados rejeitados por checksum',
);

// PT-F3
const parsed = JSON.parse(text) as Record<string, unknown>;
parsed.hmac_signature = 'f'.repeat(64);
const badSignature = validateBackupEnvelopeText(JSON.stringify(parsed));
assert(
  !badSignature.ok && badSignature.code === 'signature_invalid',
  'PT-F3 assinatura adulterada rejeitada',
);

// PT-F4
const foreign = JSON.stringify({
  magic: 'SOME_OTHER_APP_BACKUP',
  app_id: 'outro-app',
  format_version: 1,
});
const foreignResult = validateBackupEnvelopeText(foreign);
assert(
  !foreignResult.ok && foreignResult.code === 'foreign_file',
  'PT-F4 arquivo estranho nunca reconhecido',
);

// PT-F5
const name = buildBackupFileName('pre_restore', new Date('2026-12-20T03:30:00Z'));
assert(
  /^MQ_BACKUP_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}_pre_restore\.mqbackup$/.test(name),
  `PT-F5 nome canonico (${name})`,
);

console.log('TODOS OS TESTES DE FORMATO PASSARAM.');
