import crypto from 'node:crypto';

const CIPHER_ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const CIPHER_VERSION = 'v1';

// Chave efêmera exclusiva para desenvolvimento local caso nenhuma variável de ambiente esteja definida.
let ephemeralDevSecret: string | null = null;

function cleanSecret(raw: string | undefined): string {
  if (!raw) return '';
  return raw.trim().replace(/^["']+|["']+$/g, '').trim();
}

/**
 * Resolve o segredo base usando exclusivamente variáveis de ambiente do servidor:
 * 1. process.env.WHATSAPP_OTP_ENCRYPTION_SECRET (preferencial)
 * 2. process.env.ADMIN_LOGIN_CODE_SECRET (fallback seguro caso a nova env ainda não exista)
 * 3. process.env.SUPABASE_SERVICE_ROLE_KEY (fallback secundário de servidor)
 */
function resolveRawEncryptionSecret(secretOverride?: string): string {
  const explicit = cleanSecret(secretOverride);
  if (explicit) return explicit;

  const primary = cleanSecret(process.env.WHATSAPP_OTP_ENCRYPTION_SECRET);
  if (primary) return primary;

  const fallback = cleanSecret(process.env.ADMIN_LOGIN_CODE_SECRET);
  if (fallback) return fallback;

  const secondary = cleanSecret(process.env.SUPABASE_SERVICE_ROLE_KEY);
  if (secondary) return secondary;

  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'WHATSAPP_OTP_ENCRYPTION_SECRET não configurada no ambiente de produção.',
    );
  }

  if (!ephemeralDevSecret) {
    ephemeralDevSecret = crypto.randomBytes(32).toString('hex');
  }
  return ephemeralDevSecret;
}

/**
 * Deriva uma chave simétrica de exatamente 32 bytes (256 bits) via SHA-256.
 */
function deriveAes256Key(secretOverride?: string): Buffer {
  const rawSecret = resolveRawEncryptionSecret(secretOverride);
  return crypto
    .createHash('sha256')
    .update(`mq-whatsapp-otp-v1:${rawSecret}`, 'utf8')
    .digest();
}

/**
 * Gera um código numérico criptograficamente seguro de exatamente 6 dígitos (100000 a 999999).
 */
export function generateSixDigitCode(): string {
  return crypto.randomInt(100_000, 1_000_000).toString();
}

/**
 * Calcula o hash SHA-256 em hexadecimal (64 caracteres) do código OTP.
 */
export function hashCode(code: string): string {
  const normalized = code.trim();
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex');
}

/**
 * Cifra o código OTP com AES-256-GCM usando IV aleatório de 12 bytes.
 * Formato persistido: `v1:<iv_base64url>:<authTag_base64url>:<ciphertext_base64url>`.
 */
export function encryptCode(code: string, secretOverride?: string): string {
  const normalized = code.trim();
  if (!normalized) {
    throw new Error('Código vazio não pode ser cifrado.');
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

/**
 * Decifra um payload AES-256-GCM gerado por `encryptCode`.
 * Falha com erro se o payload estiver corrompido, adulterado ou cifrado com outro segredo.
 */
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

  if (iv.length !== IV_BYTES || authTag.length !== AUTH_TAG_BYTES || encrypted.length === 0) {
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

/**
 * Comparação em tempo constante entre dois hashes hexadecimais usando `crypto.timingSafeEqual`.
 */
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
