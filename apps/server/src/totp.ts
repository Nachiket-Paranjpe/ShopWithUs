import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const TOTP_STEP_SECONDS = 30;
const TOTP_DIGITS = 6;
const PENDING_TOKEN_TTL_MS = 5 * 60 * 1000;

export function base32Encode(buffer: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

export function base32Decode(encoded: string): Buffer {
  const cleaned = encoded.toUpperCase().replace(/[\s=-]+/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) {
      throw new Error('Invalid Base32 character in TOTP secret.');
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function generateTotpSecret(numBytes = 20): string {
  return base32Encode(randomBytes(numBytes));
}

export function buildOtpAuthUri(options: {
  issuer: string;
  accountLabel: string;
  secret: string;
}): string {
  const label = `${encodeURIComponent(options.issuer)}:${encodeURIComponent(options.accountLabel)}`;
  const params = new URLSearchParams({
    secret: options.secret,
    issuer: options.issuer,
    algorithm: 'SHA1',
    digits: String(TOTP_DIGITS),
    period: String(TOTP_STEP_SECONDS),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

export function computeTotpCode(
  secret: string,
  timestampMs: number = Date.now(),
  stepOffset = 0,
): string {
  const key = base32Decode(secret);
  const counter = Math.floor(timestampMs / 1000 / TOTP_STEP_SECONDS) + stepOffset;
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter), 0);

  const hmac = createHmac('sha1', key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const codeInt =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(codeInt % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, '0');
}

/**
 * Verifies a 6-digit RFC 6238 TOTP code allowing ±1 time step (±30s) clock drift.
 */
export function verifyTotpCode(
  secret: string,
  candidateCode: string,
  timestampMs: number = Date.now(),
  windowSteps = 1,
): boolean {
  const code = candidateCode.trim();
  if (!/^\d{6}$/.test(code)) return false;
  const candidateBuf = Buffer.from(code, 'utf8');
  for (let offset = -windowSteps; offset <= windowSteps; offset += 1) {
    const expected = computeTotpCode(secret, timestampMs, offset);
    const expectedBuf = Buffer.from(expected, 'utf8');
    if (expectedBuf.length === candidateBuf.length && timingSafeEqual(expectedBuf, candidateBuf)) {
      return true;
    }
  }
  return false;
}

export function generateRecoveryCodes(count = 8): string[] {
  const codes: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const raw = randomBytes(4).toString('hex').toUpperCase();
    codes.push(`${raw.slice(0, 4)}-${raw.slice(4, 8)}`);
  }
  return codes;
}

export function normalizeRecoveryCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-F0-9]/g, '');
}

export function hashRecoveryCode(code: string, userId: string): string {
  const normalized = normalizeRecoveryCode(code);
  const pepper = process.env.QUICKSYNC_VAULT_KEY || 'dev-2fa-recovery-pepper';
  return createHash('sha256')
    .update(`${pepper}:recovery:${userId}:${normalized}`, 'utf8')
    .digest('hex');
}

export function consumeRecoveryCode(
  storedHashes: string[],
  candidateCode: string,
  userId: string,
): { matched: boolean; remainingHashes: string[] } {
  const candidateHash = Buffer.from(hashRecoveryCode(candidateCode, userId), 'hex');
  let matchedIdx = -1;
  for (let i = 0; i < storedHashes.length; i += 1) {
    const expected = Buffer.from(storedHashes[i], 'hex');
    if (expected.length === candidateHash.length && timingSafeEqual(expected, candidateHash)) {
      matchedIdx = i;
      break;
    }
  }
  if (matchedIdx === -1) {
    return { matched: false, remainingHashes: storedHashes };
  }
  const remainingHashes = storedHashes.filter((_, idx) => idx !== matchedIdx);
  return { matched: true, remainingHashes };
}

function getPendingTokenKey(): Buffer {
  const seed = process.env.QUICKSYNC_VAULT_KEY?.trim() || 'dev-only-pending-2fa-secret';
  return createHash('sha256').update(`pending-2fa:${seed}`, 'utf8').digest();
}

export interface Pending2faPayload {
  userId: string;
  mobile: string;
  exp: number;
}

export function signPending2faToken(userId: string, mobile: string, ttlMs = PENDING_TOKEN_TTL_MS): string {
  const payload: Pending2faPayload = {
    userId,
    mobile,
    exp: Date.now() + ttlMs,
  };
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', getPendingTokenKey()).update(body, 'utf8').digest('base64url');
  return `${body}.${sig}`;
}

export function verifyPending2faToken(token: string): Pending2faPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  if (!body || !sig) return null;
  const expectedSig = createHmac('sha256', getPendingTokenKey()).update(body, 'utf8').digest('base64url');
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Pending2faPayload;
    if (!parsed.userId || !parsed.mobile || typeof parsed.exp !== 'number') return null;
    if (Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}
