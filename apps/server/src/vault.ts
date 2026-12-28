import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const KEY_LENGTH = 32;
const FORMAT_VERSION = 'v1';

let cachedKey: Buffer | null = null;
let warnedAboutFallback = false;

/**
 * Resolves the 32-byte AES-256-GCM encryption key from QUICKSYNC_VAULT_KEY.
 * Supports:
 * - 64-character hex string (32 raw bytes)
 * - 44-character base64 string decoding to 32 bytes
 * - Arbitrary passphrase derived via scrypt
 *
 * If unset in local dev, derives a deterministic dev-only key and warns once.
 * Never ship the fallback in production.
 */
function getVaultKey(): Buffer {
  if (cachedKey) return cachedKey;

  const envKey = process.env.QUICKSYNC_VAULT_KEY?.trim();
  if (envKey) {
    if (/^[0-9a-fA-F]{64}$/.test(envKey)) {
      cachedKey = Buffer.from(envKey, 'hex');
      return cachedKey;
    }
    const asBase64 = Buffer.from(envKey, 'base64');
    if (asBase64.length === KEY_LENGTH && asBase64.toString('base64') === envKey) {
      cachedKey = asBase64;
      return cachedKey;
    }
    cachedKey = scryptSync(envKey, 'quicksync-vault-salt-v1', KEY_LENGTH);
    return cachedKey;
  }

  if (!warnedAboutFallback) {
    warnedAboutFallback = true;
    console.warn(
      '[vault] WARNING: QUICKSYNC_VAULT_KEY is not set. Using a deterministic DEV-ONLY fallback key. Set QUICKSYNC_VAULT_KEY (32-byte hex or base64) in production.',
    );
  }
  const devSeed = `quicksync-dev-only-ephemeral:${process.env.USER ?? process.env.USERNAME ?? 'local'}:v1`;
  cachedKey = createHash('sha256').update(devSeed, 'utf8').digest();
  return cachedKey;
}

export function isVaultUsingEnvKey(): boolean {
  return Boolean(process.env.QUICKSYNC_VAULT_KEY?.trim());
}

/**
 * Encrypts a secret string (OAuth token, API key, session credential) with AES-256-GCM.
 * Output format: `v1:<iv_b64>:<authTag_b64>:<ciphertext_b64>`
 */
export function encryptSecret(plaintext: string): string {
  const key = getVaultKey();
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return [
    FORMAT_VERSION,
    iv.toString('base64'),
    authTag.toString('base64'),
    ciphertext.toString('base64'),
  ].join(':');
}

/**
 * Decrypts a payload previously produced by `encryptSecret`.
 * Throws if format is invalid or authentication tag verification fails.
 */
export function decryptSecret(payload: string): string {
  const parts = payload.split(':');
  if (parts.length !== 4 || parts[0] !== FORMAT_VERSION) {
    throw new Error('Invalid encrypted vault payload format');
  }
  const [, ivB64, tagB64, dataB64] = parts;
  const iv = Buffer.from(ivB64, 'base64');
  const authTag = Buffer.from(tagB64, 'base64');
  const ciphertext = Buffer.from(dataB64, 'base64');

  const key = getVaultKey();
  const decipher = createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plaintext.toString('utf8');
}

/**
 * Produces a safe display mask for audit logs / metadata without ever exposing the raw secret.
 */
export function maskSecret(secret: string): string {
  const trimmed = secret.trim();
  if (trimmed.length <= 4) return '••••';
  return `••••${trimmed.slice(-4)}`;
}
