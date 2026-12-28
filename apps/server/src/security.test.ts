import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PROVIDER_META,
  type PermissionLevel,
  type ProviderConnection,
  type ProviderId,
} from '@quicksync/shared';

// Set a deterministic 32-byte hex key before importing vault.ts so tests never rely on the dev fallback.
process.env.QUICKSYNC_VAULT_KEY =
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const mockAuditLogs: Array<{
  provider: ProviderId | 'system';
  action: string;
  policyDecision: 'allowed' | 'prompted' | 'denied' | 'info';
  summary: string;
  details?: Record<string, unknown> | null;
}> = [];

const mockPermissions: Record<
  ProviderId,
  { readPermission: PermissionLevel; cartWritePermission: PermissionLevel }
> = {
  zepto: { readPermission: 'allow', cartWritePermission: 'ask' },
  blinkit: { readPermission: 'allow', cartWritePermission: 'deny' },
};

// Mock ./db.js so importing policy.ts never opens or mutates quicksync.sqlite.
vi.mock('./db.js', () => ({
  getProviderConnection: (provider: ProviderId): ProviderConnection => ({
    provider,
    meta: PROVIDER_META[provider],
    status: 'connected',
    accountLabel: null,
    readPermission: mockPermissions[provider].readPermission,
    cartWritePermission: mockPermissions[provider].cartWritePermission,
    hasStoredCredentials: false,
    expiresAt: null,
    updatedAt: new Date(0).toISOString(),
  }),
  insertAuditLog: (entry: (typeof mockAuditLogs)[number]) => {
    mockAuditLogs.push(entry);
  },
}));

const { decryptSecret, encryptSecret, maskSecret } = await import('./vault.js');
const { checkPolicy } = await import('./policy.js');

describe('vault encryption helpers', () => {
  it('round-trips secrets through encryptSecret and decryptSecret', () => {
    const samples = [
      'oauth_token_super_secret_123456',
      JSON.stringify({ accessToken: 'abc', refreshToken: 'xyz' }),
      'unicode-₹-सैंपल',
      '',
    ];
    for (const secret of samples) {
      const encrypted = encryptSecret(secret);
      expect(encrypted.startsWith('v1:')).toBe(true);
      expect(encrypted.split(':')).toHaveLength(4);
      expect(encrypted).not.toContain(secret === '' ? 'NON_EMPTY_SENTINEL' : secret);
      expect(decryptSecret(encrypted)).toBe(secret);
    }
  });

  it('uses a unique random IV for every encryption call', () => {
    const payloadA = encryptSecret('same-plaintext-secret');
    const payloadB = encryptSecret('same-plaintext-secret');
    const ivA = payloadA.split(':')[1];
    const ivB = payloadB.split(':')[1];

    expect(payloadA).not.toBe(payloadB);
    expect(ivA).not.toBe(ivB);
    expect(decryptSecret(payloadA)).toBe('same-plaintext-secret');
    expect(decryptSecret(payloadB)).toBe('same-plaintext-secret');
  });

  it('throws on tampered ciphertext, authTag, or invalid format', () => {
    const encrypted = encryptSecret('tamper-sensitive-token');
    const [version, iv, tag, ciphertext] = encrypted.split(':');

    // Flip a byte in ciphertext
    const ctBuf = Buffer.from(ciphertext, 'base64');
    ctBuf[0] ^= 0xff;
    expect(() =>
      decryptSecret([version, iv, tag, ctBuf.toString('base64')].join(':')),
    ).toThrow();

    // Flip a byte in authTag
    const tagBuf = Buffer.from(tag, 'base64');
    tagBuf[0] ^= 0xff;
    expect(() =>
      decryptSecret([version, iv, tagBuf.toString('base64'), ciphertext].join(':')),
    ).toThrow();

    // Invalid format strings
    expect(() => decryptSecret('invalid-payload')).toThrow('Invalid encrypted vault payload format');
    expect(() => decryptSecret(`v2:${iv}:${tag}:${ciphertext}`)).toThrow(
      'Invalid encrypted vault payload format',
    );
  });

  it('masks secrets without leaking the full value', () => {
    const longSecret = 'sk_live_9876543210abcd';
    const masked = maskSecret(longSecret);
    expect(masked).toBe('••••abcd');
    expect(masked).not.toBe(longSecret);
    expect(masked).not.toContain('sk_live');

    expect(maskSecret('1234')).toBe('••••');
    expect(maskSecret('  ab  ')).toBe('••••');
    expect(maskSecret('')).toBe('••••');
  });
});

describe('Sentinel policy gate (checkPolicy)', () => {
  beforeEach(() => {
    mockAuditLogs.length = 0;
    mockPermissions.zepto = { readPermission: 'allow', cartWritePermission: 'ask' };
    mockPermissions.blinkit = { readPermission: 'allow', cartWritePermission: 'deny' };
  });

  it('prompts (403) unapproved cart_write when permission is ask', () => {
    const result = checkPolicy('zepto', 'cart_write', { userApproved: false });
    expect(result.allowed).toBe(false);
    expect(result.decision).toBe('prompted');
    expect(result.statusCode).toBe(403);
    expect(result.permissionLevel).toBe('ask');
    expect(mockAuditLogs).toHaveLength(1);
    expect(mockAuditLogs[0].policyDecision).toBe('prompted');
  });

  it('prompts (403) unapproved cart_write even when permission is allow', () => {
    mockPermissions.zepto.cartWritePermission = 'allow';
    const result = checkPolicy('zepto', 'cart_write');
    expect(result.allowed).toBe(false);
    expect(result.decision).toBe('prompted');
    expect(result.statusCode).toBe(403);
    expect(result.permissionLevel).toBe('allow');
    expect(mockAuditLogs).toHaveLength(1);
    expect(mockAuditLogs[0].policyDecision).toBe('prompted');
  });

  it('hard-blocks (403 denied) when permission is deny even if userApproved is true', () => {
    const result = checkPolicy('blinkit', 'cart_write', { userApproved: true });
    expect(result.allowed).toBe(false);
    expect(result.decision).toBe('denied');
    expect(result.statusCode).toBe(403);
    expect(result.permissionLevel).toBe('deny');
    expect(mockAuditLogs).toHaveLength(1);
    expect(mockAuditLogs[0].policyDecision).toBe('denied');
  });

  it('permits (200 allowed) approved cart_write for both ask and allow permissions', () => {
    const askApproved = checkPolicy('zepto', 'cart_write', { userApproved: true });
    expect(askApproved).toMatchObject({
      allowed: true,
      decision: 'allowed',
      statusCode: 200,
      permissionLevel: 'ask',
    });

    mockPermissions.zepto.cartWritePermission = 'allow';
    const allowApproved = checkPolicy('zepto', 'cart_write', { userApproved: true });
    expect(allowApproved).toMatchObject({
      allowed: true,
      decision: 'allowed',
      statusCode: 200,
      permissionLevel: 'allow',
    });

    expect(mockAuditLogs).toHaveLength(2);
    expect(mockAuditLogs.every((entry) => entry.policyDecision === 'allowed')).toBe(true);
  });

  it('enforces read permission levels (allow vs ask vs deny)', () => {
    expect(checkPolicy('zepto', 'read')).toMatchObject({
      allowed: true,
      decision: 'allowed',
      statusCode: 200,
    });

    mockPermissions.zepto.readPermission = 'ask';
    expect(checkPolicy('zepto', 'read', { userApproved: false })).toMatchObject({
      allowed: false,
      decision: 'prompted',
      statusCode: 403,
    });
    expect(checkPolicy('zepto', 'read', { userApproved: true })).toMatchObject({
      allowed: true,
      decision: 'allowed',
      statusCode: 200,
    });

    mockPermissions.zepto.readPermission = 'deny';
    expect(checkPolicy('zepto', 'read', { userApproved: true })).toMatchObject({
      allowed: false,
      decision: 'denied',
      statusCode: 403,
    });
  });

  it('enforces explicit approval and deny check on order_place', () => {
    expect(checkPolicy('zepto', 'order_place', { userApproved: false })).toMatchObject({
      allowed: false,
      decision: 'prompted',
      statusCode: 403,
    });
    expect(checkPolicy('zepto', 'order_place', { userApproved: true })).toMatchObject({
      allowed: true,
      decision: 'allowed',
      statusCode: 200,
    });
    expect(checkPolicy('blinkit', 'order_place', { userApproved: true })).toMatchObject({
      allowed: false,
      decision: 'denied',
      statusCode: 403,
    });
  });
});
