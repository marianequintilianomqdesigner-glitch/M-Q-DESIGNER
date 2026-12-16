import crypto from 'node:crypto';

const CIPHER_ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const CIPHER_VERSION = 'v1';

let ephemeralDevSecret: string | null = null;

function cleanSecret(raw: string | undefined): string {
  if (!raw) return '';
  return raw.trim().replace(/^["']+|["']+$/g, '').trim();
}

/**
 * Resolve o segredo base usando exclusivamente variáveis de ambiente do servidor.
 */
function resolveRawEncryptionSecret(secretOverride?: string): string {
  const explicit = cleanSecret(secretOverride);
  if (explicit) return explicit;

  const primary = cleanSecret(process.env.TOKEN_ENCRYPTION_SECRET);
  if (primary) return primary;

  const legacy = cleanSecret(process.env.WHATSAPP_OTP_ENCRYPTION_SECRET);
  if (legacy) return legacy;

  const fallback = cleanSecret(process.env.ADMIN_LOGIN_CODE_SECRET);
  if (fallback) return fallback;

  const secondary = cleanSecret(process.env.SUPABASE_SERVICE_ROLE_KEY);
  if (secondary) return secondary;

  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'Segredo criptográfico de servidor não configurado no ambiente de produção.',
    );
  }

  if (!ephemeralDevSecret) {
    ephemeralDevSecret = crypto.randomBytes(32).toString('hex');
  }
  return ephemeralDevSecret;
}

function deriveAes256Key(secretOverride?: string): Buffer {
  const rawSecret = resolveRawEncryptionSecret(secretOverride);
  return crypto
    .createHash('sha256')
    .update(`mq-whatsapp-otp-v1:${rawSecret}`, 'utf8')
    .digest();
}

export function generateSixDigitCode(): string {
  return crypto.randomInt(100_000, 1_000_000).toString();
}

export function hashCode(code: string): string {
  const normalized = code.trim();
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex');
}

export function encryptCode(code: string, secretOverride?: string): string {
  const normalized = code.trim();
  if (!normalized) {
    throw new Error('Conteúdo vazio não pode ser cifrado.');
  }

  const key = deriveAes256Key(secretOverride);
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(CIPHER_ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_BYTES,
  });

  const encrypted = Buffer.concat([
    cipher.update(normalized, 'utf8'),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();

  return [
    CIPHER_VERSION,
    iv.toString('base64url'),
    authTag.toString('base64url'),
    encrypted.toString('base64url'),
  ].join(':');
}

export function decryptCode(
  ciphertext: string,
  secretOverride?: string,
): string {
  if (typeof ciphertext !== 'string' || !ciphertext.trim()) {
    throw new Error('Payload criptografado ausente ou inválido.');
  }

  const parts = ciphertext.trim().split(':');
  if (parts.length !== 4 || parts[0] !== CIPHER_VERSION) {
    throw new Error('Formato de payload criptografado inválido.');
  }

  const [, ivB64, tagB64, dataB64] = parts;
  if (!ivB64 || !tagB64 || !dataB64) {
    throw new Error('Payload criptografado incompleto.');
  }

  const iv = Buffer.from(ivB64, 'base64url');
  const authTag = Buffer.from(tagB64, 'base64url');
  const encrypted = Buffer.from(dataB64, 'base64url');

  if (
    iv.length !== IV_BYTES ||
    authTag.length !== AUTH_TAG_BYTES ||
    encrypted.length === 0
  ) {
    throw new Error('Parâmetros criptográficos inválidos.');
  }

  const key = deriveAes256Key(secretOverride);
  const decipher = crypto.createDecipheriv(CIPHER_ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_BYTES,
  });
  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([
    decipher.update(encrypted),
    decipher.final(),
  ]);

  return decrypted.toString('utf8');
}

export function safeCompareHash(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') {
    return false;
  }
  const cleanA = a.trim();
  const cleanB = b.trim();
  if (!cleanA || !cleanB) {
    return false;
  }

  const bufA = Buffer.from(cleanA, 'utf8');
  const bufB = Buffer.from(cleanB, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }

  return crypto.timingSafeEqual(bufA, bufB);
}
