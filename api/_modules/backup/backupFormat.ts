/**
 * Formato proprietário .mqbackup — envelope assinado para backup/restore do
 * sistema "Mariane Quintiliano | Nail Designer".
 *
 * Regras do formato (CONTRATO_BACKUP_RESTORE.md):
 * - Arquivo UTF-8 JSON nomeado MQ_BACKUP_YYYY-MM-DD_HH-mm-ss_<origem>.mqbackup;
 * - checksum_sha256 = SHA-256 do JSON determinístico (chaves ordenadas) de `data`;
 * - hmac_signature = HMAC-SHA256 hex sobre canonicalJSON de
 *   { checksum_sha256, format_version, app_id, origin, created_at };
 * - SOMENTE arquivos com magic + app_id + checksum + HMAC válidos são restauráveis;
 *   qualquer arquivo estranho é ignorado/marcado como não reconhecido — nunca restaurado.
 */

import crypto from 'node:crypto';

export const MQ_BACKUP_MAGIC = 'MQ_NAIL_DESIGNER_BACKUP_FILE';
export const MQ_BACKUP_APP_ID = 'mariane-quintiliano-nail-designer';
export const MQ_BACKUP_FORMAT_VERSION = 1;
export const MQ_BACKUP_EXTENSION = '.mqbackup';
export const MQ_BACKUP_TIMEZONE = 'America/Porto_Velho';

export type BackupOrigin = 'manual' | 'scheduled' | 'pre_restore' | 'uploaded';

export interface BackupEnvelope {
  magic: string;
  format_version: number;
  app_id: string;
  created_at: string;
  timezone: string;
  origin: BackupOrigin;
  created_by_email: string;
  modules_included: string[];
  record_counts: Record<string, number>;
  total_records: number;
  checksum_sha256: string;
  hmac_signature: string;
  data: Record<string, unknown[]>;
}

export interface BackupSnapshotPayload {
  readonly format_version?: number;
  readonly exported_at?: string;
  readonly modules_included?: unknown;
  readonly record_counts?: Record<string, number>;
  readonly total_records?: number;
  readonly data: Record<string, unknown[]>;
}

export type BackupValidationResult =
  | { readonly ok: true; readonly envelope: BackupEnvelope }
  | {
      readonly ok: false;
      readonly code:
        | 'invalid_json'
        | 'invalid_shape'
        | 'foreign_file'
        | 'checksum_mismatch'
        | 'signature_invalid';
      readonly message: string;
    };

/** Serialização determinística: chaves ordenadas recursivamente, sem espaços. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value ?? null);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

export function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

export function hmacSha256Hex(secret: string, input: string): string {
  return crypto.createHmac('sha256', secret).update(input, 'utf8').digest('hex');
}

/** Segredo de assinatura: BACKUP_SIGNING_SECRET (preferido) ou ADMIN_SESSION_SECRET. */
export function getBackupSigningSecret(): string {
  const primary = (process.env.BACKUP_SIGNING_SECRET ?? '').trim();
  if (primary) return primary;
  const fallback = (process.env.ADMIN_SESSION_SECRET ?? '').trim();
  if (fallback) return fallback;
  throw new Error(
    'BACKUP_SIGNING_SECRET (ou ADMIN_SESSION_SECRET) precisa estar configurado no servidor.',
  );
}

export function computeDataChecksum(data: Record<string, unknown[]>): string {
  return sha256Hex(canonicalJson(data));
}

export function computeEnvelopeSignature(envelope: {
  readonly checksum_sha256: string;
  readonly format_version: number;
  readonly app_id: string;
  readonly origin: string;
  readonly created_at: string;
}): string {
  return hmacSha256Hex(
    getBackupSigningSecret(),
    canonicalJson({
      checksum_sha256: envelope.checksum_sha256,
      format_version: envelope.format_version,
      app_id: envelope.app_id,
      origin: envelope.origin,
      created_at: envelope.created_at,
    }),
  );
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** Nome canônico do arquivo no fuso do estúdio (America/Porto_Velho). */
export function buildBackupFileName(origin: BackupOrigin, at: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: MQ_BACKUP_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(at);
  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? '00';
  const stamp = `${get('year')}-${get('month')}-${get('day')}_${get('hour')}-${get('minute')}-${get('second')}`;
  return `MQ_BACKUP_${stamp}_${origin}${MQ_BACKUP_EXTENSION}`;
}

export function buildBackupEnvelope(options: {
  readonly snapshot: BackupSnapshotPayload;
  readonly origin: BackupOrigin;
  readonly createdByEmail: string;
  readonly createdAt?: Date;
}): BackupEnvelope {
  const createdAt = (options.createdAt ?? new Date()).toISOString();
  const data = options.snapshot.data ?? {};
  const recordCounts: Record<string, number> = {};
  let total = 0;
  for (const [table, rows] of Object.entries(data)) {
    const count = Array.isArray(rows) ? rows.length : 0;
    recordCounts[table] = count;
    total += count;
  }
  const modulesIncluded = Array.isArray(options.snapshot.modules_included)
    ? (options.snapshot.modules_included as unknown[]).filter(
        (m): m is string => typeof m === 'string',
      )
    : [];

  const checksum = computeDataChecksum(data);
  const base = {
    checksum_sha256: checksum,
    format_version: MQ_BACKUP_FORMAT_VERSION,
    app_id: MQ_BACKUP_APP_ID,
    origin: options.origin,
    created_at: createdAt,
  };

  return {
    magic: MQ_BACKUP_MAGIC,
    format_version: MQ_BACKUP_FORMAT_VERSION,
    app_id: MQ_BACKUP_APP_ID,
    created_at: createdAt,
    timezone: MQ_BACKUP_TIMEZONE,
    origin: options.origin,
    created_by_email: options.createdByEmail,
    modules_included: modulesIncluded,
    record_counts: recordCounts,
    total_records: total,
    checksum_sha256: checksum,
    hmac_signature: computeEnvelopeSignature(base),
    data,
  };
}

export function serializeBackupFile(envelope: BackupEnvelope): string {
  return `${JSON.stringify(envelope, null, 2)}\n`;
}

/**
 * Validação estrita de um arquivo .mqbackup: magic + app_id + versão + checksum
 * determinístico + HMAC. Qualquer arquivo estranho retorna ok=false e NUNCA
 * pode ser restaurado.
 */
export function validateBackupEnvelopeText(text: string): BackupValidationResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {
      ok: false,
      code: 'invalid_json',
      message: 'O arquivo não é um JSON válido.',
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      code: 'invalid_shape',
      message: 'Estrutura de arquivo de backup inválida.',
    };
  }

  const env = parsed as Partial<BackupEnvelope>;

  if (
    env.magic !== MQ_BACKUP_MAGIC ||
    env.app_id !== MQ_BACKUP_APP_ID ||
    env.format_version !== MQ_BACKUP_FORMAT_VERSION
  ) {
    return {
      ok: false,
      code: 'foreign_file',
      message:
        'Arquivo estranho ao sistema: não é um .mqbackup válido deste aplicativo. Nunca será restaurado.',
    };
  }

  if (
    typeof env.checksum_sha256 !== 'string' ||
    typeof env.hmac_signature !== 'string' ||
    typeof env.created_at !== 'string' ||
    typeof env.origin !== 'string' ||
    !env.data ||
    typeof env.data !== 'object' ||
    Array.isArray(env.data)
  ) {
    return {
      ok: false,
      code: 'invalid_shape',
      message: 'Campos obrigatórios do envelope ausentes.',
    };
  }

  const data = env.data as Record<string, unknown[]>;
  const recomputedChecksum = computeDataChecksum(data);
  if (recomputedChecksum !== env.checksum_sha256) {
    return {
      ok: false,
      code: 'checksum_mismatch',
      message: 'Checksum divergente: o arquivo foi adulterado ou corrompido.',
    };
  }

  const expectedSignature = computeEnvelopeSignature({
    checksum_sha256: env.checksum_sha256,
    format_version: env.format_version as number,
    app_id: env.app_id as string,
    origin: env.origin as string,
    created_at: env.created_at,
  });

  const a = Buffer.from(expectedSignature, 'utf8');
  const b = Buffer.from(env.hmac_signature, 'utf8');
  const signatureValid = a.length === b.length && crypto.timingSafeEqual(a, b);
  if (!signatureValid) {
    return {
      ok: false,
      code: 'signature_invalid',
      message: 'Assinatura HMAC inválida: o arquivo não foi gerado por este sistema.',
    };
  }

  return {
    ok: true,
    envelope: {
      magic: env.magic,
      format_version: env.format_version,
      app_id: env.app_id,
      created_at: env.created_at,
      timezone: typeof env.timezone === 'string' ? env.timezone : MQ_BACKUP_TIMEZONE,
      origin: env.origin as BackupOrigin,
      created_by_email: typeof env.created_by_email === 'string' ? env.created_by_email : '',
      modules_included: Array.isArray(env.modules_included)
        ? env.modules_included.filter((m): m is string => typeof m === 'string')
        : [],
      record_counts:
        env.record_counts && typeof env.record_counts === 'object'
          ? (env.record_counts as Record<string, number>)
          : {},
      total_records: typeof env.total_records === 'number' ? env.total_records : 0,
      checksum_sha256: env.checksum_sha256,
      hmac_signature: env.hmac_signature,
      data,
    },
  };
}

/** Resumo do envelope para inspeção/listagem (sem expor os dados). */
export function summarizeEnvelope(envelope: BackupEnvelope): Record<string, unknown> {
  return {
    magic: envelope.magic,
    format_version: envelope.format_version,
    app_id: envelope.app_id,
    created_at: envelope.created_at,
    timezone: envelope.timezone,
    origin: envelope.origin,
    created_by_email: envelope.created_by_email,
    modules_included: envelope.modules_included,
    record_counts: envelope.record_counts,
    total_records: envelope.total_records,
    checksum_sha256: envelope.checksum_sha256,
    hmac_signature_valid: true,
  };
}
