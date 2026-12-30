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

const TEST_USER = 'user-security-test';

const mockAuditLogs: Array<{
  userId: string;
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
  instamart: { readPermission: 'allow', cartWritePermission: 'ask' },
  blinkit: { readPermission: 'allow', cartWritePermission: 'deny' },
};

// Mock ./db.js so importing policy.ts never opens or mutates quicksync.sqlite.
vi.mock('./db.js', () => ({
  dbStore: {
    getProviderConnection: async (_userId: string, provider: ProviderId): Promise<ProviderConnection> => ({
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
    insertAuditLog: async (userId: string, entry: Omit<(typeof mockAuditLogs)[number], 'userId'>) => {
      mockAuditLogs.push({ userId, ...entry });
    },
  },
}));

const { decryptSecret, encryptSecret, maskSecret } = await import('./vault.js');
const { checkPolicy } = await import('./policy.js');

describe('vault encryption helpers', () => {
  it('round-trips secrets through encryptSecret and decryptSecret with v2 + AAD', () => {
    const samples = [
      'oauth_token_super_secret_123456',
      JSON.stringify({ accessToken: 'abc', refreshToken: 'xyz' }),
      'unicode-₹-सैंपल',
      '',
    ];
    for (const secret of samples) {
      const encrypted = encryptSecret(secret, 'user-a:zepto');
      expect(encrypted.startsWith('v2:k1:')).toBe(true);
      expect(encrypted.split(':')).toHaveLength(5);
      expect(encrypted).not.toContain(secret === '' ? 'NON_EMPTY_SENTINEL' : secret);
      expect(decryptSecret(encrypted, 'user-a:zepto')).toBe(secret);
      expect(() => decryptSecret(encrypted, 'user-b:zepto')).toThrow();
    }
  });

  it('uses a unique random IV for every encryption call', () => {
    const payloadA = encryptSecret('same-plaintext-secret');
    const payloadB = encryptSecret('same-plaintext-secret');
    const ivA = payloadA.split(':')[2];
    const ivB = payloadB.split(':')[2];

    expect(payloadA).not.toBe(payloadB);
    expect(ivA).not.toBe(ivB);
    expect(decryptSecret(payloadA)).toBe('same-plaintext-secret');
    expect(decryptSecret(payloadB)).toBe('same-plaintext-secret');
  });

  it('throws on tampered ciphertext, authTag, or invalid format', () => {
    const encrypted = encryptSecret('tamper-sensitive-token');
    const [version, keyId, iv, tag, ciphertext] = encrypted.split(':');

    const ctBuf = Buffer.from(ciphertext, 'base64');
    ctBuf[0] ^= 0xff;
    expect(() =>
      decryptSecret([version, keyId, iv, tag, ctBuf.toString('base64')].join(':')),
    ).toThrow();

    const tagBuf = Buffer.from(tag, 'base64');
    tagBuf[0] ^= 0xff;
    expect(() =>
      decryptSecret([version, keyId, iv, tagBuf.toString('base64'), ciphertext].join(':')),
    ).toThrow();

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

  it('prompts (403) unapproved cart_write when permission is ask', async () => {
    const result = await checkPolicy(TEST_USER, 'zepto', 'cart_write', { userApproved: false });
    expect(result.allowed).toBe(false);
    expect(result.decision).toBe('prompted');
    expect(result.statusCode).toBe(403);
    expect(result.permissionLevel).toBe('ask');
    expect(mockAuditLogs).toHaveLength(1);
    expect(mockAuditLogs[0].policyDecision).toBe('prompted');
  });

  it('prompts (403) unapproved cart_write even when permission is allow', async () => {
    mockPermissions.zepto.cartWritePermission = 'allow';
    const result = await checkPolicy(TEST_USER, 'zepto', 'cart_write');
    expect(result.allowed).toBe(false);
    expect(result.decision).toBe('prompted');
    expect(result.statusCode).toBe(403);
    expect(result.permissionLevel).toBe('allow');
    expect(mockAuditLogs).toHaveLength(1);
    expect(mockAuditLogs[0].policyDecision).toBe('prompted');
  });

  it('hard-blocks (403 denied) when permission is deny even if userApproved is true', async () => {
    const result = await checkPolicy(TEST_USER, 'blinkit', 'cart_write', { userApproved: true });
    expect(result.allowed).toBe(false);
    expect(result.decision).toBe('denied');
    expect(result.statusCode).toBe(403);
    expect(result.permissionLevel).toBe('deny');
    expect(mockAuditLogs).toHaveLength(1);
    expect(mockAuditLogs[0].policyDecision).toBe('denied');
  });

  it('permits (200 allowed) approved cart_write for both ask and allow permissions', async () => {
    const askApproved = await checkPolicy(TEST_USER, 'zepto', 'cart_write', { userApproved: true });
    expect(askApproved).toMatchObject({
      allowed: true,
      decision: 'allowed',
      statusCode: 200,
      permissionLevel: 'ask',
    });

    mockPermissions.zepto.cartWritePermission = 'allow';
    const allowApproved = await checkPolicy(TEST_USER, 'zepto', 'cart_write', { userApproved: true });
    expect(allowApproved).toMatchObject({
      allowed: true,
      decision: 'allowed',
      statusCode: 200,
      permissionLevel: 'allow',
    });

    expect(mockAuditLogs).toHaveLength(2);
    expect(mockAuditLogs.every((entry) => entry.policyDecision === 'allowed')).toBe(true);
  });

  it('enforces read permission levels (allow vs ask vs deny)', async () => {
    expect(await checkPolicy(TEST_USER, 'zepto', 'read')).toMatchObject({
      allowed: true,
      decision: 'allowed',
      statusCode: 200,
    });

    mockPermissions.zepto.readPermission = 'ask';
    expect(await checkPolicy(TEST_USER, 'zepto', 'read', { userApproved: false })).toMatchObject({
      allowed: false,
      decision: 'prompted',
      statusCode: 403,
    });
    expect(await checkPolicy(TEST_USER, 'zepto', 'read', { userApproved: true })).toMatchObject({
      allowed: true,
      decision: 'allowed',
      statusCode: 200,
    });

    mockPermissions.zepto.readPermission = 'deny';
    expect(await checkPolicy(TEST_USER, 'zepto', 'read', { userApproved: true })).toMatchObject({
      allowed: false,
      decision: 'denied',
      statusCode: 403,
    });
  });

  it('enforces explicit approval and deny check on order_place', async () => {
    expect(await checkPolicy(TEST_USER, 'zepto', 'order_place', { userApproved: false })).toMatchObject({
      allowed: false,
      decision: 'prompted',
      statusCode: 403,
    });
    expect(await checkPolicy(TEST_USER, 'zepto', 'order_place', { userApproved: true })).toMatchObject({
      allowed: true,
      decision: 'allowed',
      statusCode: 200,
    });
    expect(await checkPolicy(TEST_USER, 'blinkit', 'order_place', { userApproved: true })).toMatchObject({
      allowed: false,
      decision: 'denied',
      statusCode: 403,
    });
  });
});
