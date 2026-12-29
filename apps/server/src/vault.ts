import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const KEY_LENGTH = 32;
const FORMAT_V1 = 'v1';
const FORMAT_V2 = 'v2';

let cachedKey: Buffer | null = null;
let cachedKeySource: string | undefined;
let warnedAboutFallback = false;

function deriveKeyFromMaterial(raw: string): Buffer {
  const trimmed = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  const asBase64 = Buffer.from(trimmed, 'base64');
  if (asBase64.length === KEY_LENGTH && asBase64.toString('base64') === trimmed) {
    return asBase64;
  }
  return scryptSync(trimmed, 'quicksync-vault-salt-v1', KEY_LENGTH);
}

export function getActiveVaultKeyId(): string {
  const raw = process.env.QUICKSYNC_VAULT_KEY_ID?.trim();
  return raw && /^[a-zA-Z0-9_-]{1,24}$/.test(raw) ? raw : 'k1';
}

function getRetiredVaultKey(keyId: string): Buffer | null {
  const raw = process.env.QUICKSYNC_VAULT_RETIRED_KEYS?.trim();
  if (!raw) return null;
  for (const entry of raw.split(',')) {
    const eqIdx = entry.indexOf('=');
    if (eqIdx <= 0) continue;
    const id = entry.slice(0, eqIdx).trim();
    const secret = entry.slice(eqIdx + 1).trim();
    if (id === keyId && secret) {
      return deriveKeyFromMaterial(secret);
    }
  }
  return null;
}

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
function getVaultKey(keyId?: string): Buffer {
  const activeKeyId = getActiveVaultKeyId();
  if (keyId && keyId !== activeKeyId) {
    const retired = getRetiredVaultKey(keyId);
    if (retired) return retired;
    throw new Error(`Unknown vault key id: ${keyId}`);
  }

  const envKey = process.env.QUICKSYNC_VAULT_KEY?.trim();
  if (cachedKey && cachedKeySource === envKey) {
    return cachedKey;
  }

  if (envKey) {
    cachedKey = deriveKeyFromMaterial(envKey);
    cachedKeySource = envKey;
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
  cachedKeySource = undefined;
  return cachedKey;
}

export function isVaultUsingEnvKey(): boolean {
  return Boolean(process.env.QUICKSYNC_VAULT_KEY?.trim());
}

/**
 * Encrypts a secret string (OAuth token, API key, session credential) with AES-256-GCM.
 * Output format: `v2:<keyId>:<iv_b64>:<authTag_b64>:<ciphertext_b64>`
 *
 * When `aad` is provided (e.g., `${userId}:${provider}`), GCM binds the ciphertext
 * cryptographically to that context so row swaps fail authentication.
 */
export function encryptSecret(plaintext: string, aad?: string): string {
  const keyId = getActiveVaultKeyId();
  const key = getVaultKey(keyId);
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  if (aad) {
    cipher.setAAD(Buffer.from(aad, 'utf8'));
  }
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return [
    FORMAT_V2,
    keyId,
    iv.toString('base64'),
    authTag.toString('base64'),
    ciphertext.toString('base64'),
  ].join(':');
}

/**
 * Decrypts a payload previously produced by `encryptSecret` (`v1` or `v2`).
 * Throws if format is invalid, AAD mismatches, or authentication tag verification fails.
 */
export function decryptSecret(payload: string, aad?: string): string {
  const parts = payload.split(':');
  let keyId: string | undefined;
  let ivB64: string;
  let tagB64: string;
  let dataB64: string;

  if (parts.length === 4 && parts[0] === FORMAT_V1) {
    [, ivB64, tagB64, dataB64] = parts;
  } else if (parts.length === 5 && parts[0] === FORMAT_V2) {
    [, keyId, ivB64, tagB64, dataB64] = parts;
  } else {
    throw new Error('Invalid encrypted vault payload format');
  }

  const iv = Buffer.from(ivB64, 'base64');
  const authTag = Buffer.from(tagB64, 'base64');
  const ciphertext = Buffer.from(dataB64, 'base64');

  const key = getVaultKey(keyId);
  const decipher = createDecipheriv(ALGORITHM, key, iv);
  if (aad) {
    decipher.setAAD(Buffer.from(aad, 'utf8'));
  }
  decipher.setAuthTag(authTag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plaintext.toString('utf8');
}

/**
 * Returns true if the ciphertext uses legacy `v1` format or a retired key ID
 * and should be re-encrypted with the active key.
 */
export function needsVaultReencrypt(payload: string): boolean {
  const parts = payload.split(':');
  if (parts[0] === FORMAT_V1) return true;
  if (parts[0] === FORMAT_V2 && parts.length === 5) {
    return parts[1] !== getActiveVaultKeyId();
  }
  return false;
}

/**
 * Produces a safe display mask for audit logs / metadata without ever exposing the raw secret.
 */
export function maskSecret(secret: string): string {
  const trimmed = secret.trim();
  if (trimmed.length <= 4) return '••••';
  return `••••${trimmed.slice(-4)}`;
}
