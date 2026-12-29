import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PROVIDER_META,
  type ProviderConnection,
  type ProviderId,
} from '@quicksync/shared';

process.env.QUICKSYNC_VAULT_KEY =
  'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789';

const TEST_USER = 'user-oauth-test';

interface MockRow {
  status: 'connected' | 'disconnected' | 'expired';
  accountLabel: string | null;
  encryptedCredentials: string | null;
  expiresAt: string | null;
}

const mockStore = new Map<string, MockRow>();
const mockLocks = new Set<string>();
const mockAuditLogs: Array<{ action: string; policyDecision: string; summary: string }> = [];

function keyOf(userId: string, provider: ProviderId): string {
  return `${userId}:${provider}`;
}

vi.mock('./db.js', () => ({
  dbStore: {
    getProviderConnection: async (userId: string, provider: ProviderId): Promise<ProviderConnection> => {
      const row = mockStore.get(keyOf(userId, provider)) ?? {
        status: 'disconnected',
        accountLabel: null,
        encryptedCredentials: null,
        expiresAt: null,
      };
      return {
        provider,
        meta: PROVIDER_META[provider],
        status: row.status,
        accountLabel: row.accountLabel,
        readPermission: 'allow',
        cartWritePermission: 'ask',
        hasStoredCredentials: Boolean(row.encryptedCredentials),
        expiresAt: row.expiresAt,
        updatedAt: new Date(0).toISOString(),
      };
    },
    getRawEncryptedCredentials: async (userId: string, provider: ProviderId) => {
      const row = mockStore.get(keyOf(userId, provider));
      if (!row) return null;
      return {
        status: row.status,
        encryptedCredentials: row.encryptedCredentials,
        expiresAt: row.expiresAt,
      };
    },
    storeProviderEncryptedCredentials: async (
      userId: string,
      provider: ProviderId,
      encryptedCredentials: string,
      accountLabel: string,
      expiresAt: string | null = null,
    ): Promise<ProviderConnection> => {
      mockStore.set(keyOf(userId, provider), {
        status: 'connected',
        accountLabel,
        encryptedCredentials,
        expiresAt,
      });
      return {
        provider,
        meta: PROVIDER_META[provider],
        status: 'connected',
        accountLabel,
        readPermission: 'allow',
        cartWritePermission: 'ask',
        hasStoredCredentials: true,
        expiresAt,
        updatedAt: new Date().toISOString(),
      };
    },
    markProviderExpired: async (userId: string, provider: ProviderId): Promise<ProviderConnection> => {
      const prev = mockStore.get(keyOf(userId, provider));
      const preserved =
        prev?.accountLabel && prev.accountLabel !== 'Disconnected'
          ? prev.accountLabel
          : 'Session expired';
      mockStore.set(keyOf(userId, provider), {
        status: 'expired',
        accountLabel: preserved,
        encryptedCredentials: null,
        expiresAt: null,
      });
      return {
        provider,
        meta: PROVIDER_META[provider],
        status: 'expired',
        accountLabel: preserved,
        readPermission: 'allow',
        cartWritePermission: 'ask',
        hasStoredCredentials: false,
        expiresAt: null,
        updatedAt: new Date().toISOString(),
      };
    },
    acquireRefreshLock: async (userId: string, provider: ProviderId) => {
      const k = keyOf(userId, provider);
      if (mockLocks.has(k)) return null;
      mockLocks.add(k);
      return { token: 'mock-lock' };
    },
    releaseRefreshLock: async (userId: string, provider: ProviderId) => {
      mockLocks.delete(keyOf(userId, provider));
    },
    consumeOAuthSession: async () => null,
    saveOAuthSession: async () => {},
    getDefaultLocation: async () => null,
    getOrCreateProviderDeviceId: async () => 'test-device-id',
    getRemoteCartSnapshot: async () => null,
    insertAuditLog: async (_userId: string, entry: { action: string; policyDecision: string; summary: string }) => {
      mockAuditLogs.push(entry);
    },
  },
}));

const { decryptSecret, encryptSecret } = await import('./vault.js');
const { ensureFreshBearerToken, getConnectionTokenMeta } = await import('./mcpClient.js');
const {
  armOAuthLoopbackListener,
  closeOAuthLoopbackListener,
  isOAuthLoopbackActive,
} = await import('./oauthLoopback.js');

function seedZeptoOAuth(opts: {
  accessToken: string;
  refreshToken: string | null;
  clientId?: string;
  tokenEndpoint?: string;
  expiresInMs: number;
  accountLabel?: string;
}) {
  mockStore.set(keyOf(TEST_USER, 'zepto'), {
    status: 'connected',
    accountLabel: opts.accountLabel ?? '+91 ••••••3210',
    encryptedCredentials: encryptSecret(
      JSON.stringify({
        type: 'oauth2',
        accessToken: opts.accessToken,
        refreshToken: opts.refreshToken,
        clientId: opts.clientId ?? 'dcr-client-123',
        tokenEndpoint: opts.tokenEndpoint ?? 'https://auth.zepto.co.in/token',
        tokenType: 'Bearer',
        scope: 'tools:read dev.ucp.shopping.cart:manage',
        mobileMasked: '+91 ••••••3210',
      }),
      `${TEST_USER}:zepto`,
    ),
    expiresAt: new Date(Date.now() + opts.expiresInMs).toISOString(),
  });
}

describe('OAuth token lifecycle & refresh rotation', () => {
  beforeEach(() => {
    mockStore.clear();
    mockLocks.clear();
    mockAuditLogs.length = 0;
  });

  it('returns existing access token without refreshing when well before expiry', async () => {
    seedZeptoOAuth({
      accessToken: 'valid-access-1',
      refreshToken: 'valid-refresh-1',
      expiresInMs: 60 * 60 * 1000,
    });

    const fetchMock = vi.fn();
    const res = await ensureFreshBearerToken(TEST_USER, 'zepto', { fetchImpl: fetchMock });

    expect(res).toEqual({ ok: true, token: 'valid-access-1', refreshed: false });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await getConnectionTokenMeta(TEST_USER, 'zepto')).toEqual({ hasRefreshToken: true });
  });

  it('proactively refreshes, rotates refresh_token, sends client_id, and preserves masked label', async () => {
    seedZeptoOAuth({
      accessToken: 'expiring-access',
      refreshToken: 'old-refresh',
      clientId: 'dcr-client-xyz',
      expiresInMs: 60 * 1000,
    });

    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const bodyStr = String(init?.body ?? '');
      expect(bodyStr).toContain('grant_type=refresh_token');
      expect(bodyStr).toContain('refresh_token=old-refresh');
      expect(bodyStr).toContain('client_id=dcr-client-xyz');
      return new Response(
        JSON.stringify({
          access_token: 'new-access-2',
          refresh_token: 'new-refresh-2',
          token_type: 'Bearer',
          expires_in: 3600,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const res = await ensureFreshBearerToken(TEST_USER, 'zepto', { fetchImpl: fetchMock });
    expect(res).toEqual({ ok: true, token: 'new-access-2', refreshed: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const saved = mockStore.get(keyOf(TEST_USER, 'zepto'))!;
    expect(saved.status).toBe('connected');
    expect(saved.accountLabel).toBe('+91 ••••••3210');
    const decoded = JSON.parse(decryptSecret(saved.encryptedCredentials!, `${TEST_USER}:zepto`)) as {
      accessToken: string;
      refreshToken: string;
      clientId: string;
    };
    expect(decoded.accessToken).toBe('new-access-2');
    expect(decoded.refreshToken).toBe('new-refresh-2');
    expect(decoded.clientId).toBe('dcr-client-xyz');
  });

  it('deduplicates concurrent refresh calls with a single-flight lock', async () => {
    seedZeptoOAuth({
      accessToken: 'old-access',
      refreshToken: 'single-use-refresh',
      expiresInMs: -5000,
    });

    let callCount = 0;
    const fetchMock = vi.fn(async () => {
      callCount += 1;
      await new Promise((r) => setTimeout(r, 30));
      return new Response(
        JSON.stringify({
          access_token: 'shared-fresh-token',
          refresh_token: 'rotated-refresh',
          token_type: 'Bearer',
          expires_in: 3600,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const [a, b, c] = await Promise.all([
      ensureFreshBearerToken(TEST_USER, 'zepto', { fetchImpl: fetchMock }),
      ensureFreshBearerToken(TEST_USER, 'zepto', { fetchImpl: fetchMock }),
      ensureFreshBearerToken(TEST_USER, 'zepto', { fetchImpl: fetchMock }),
    ]);

    expect(callCount).toBe(1);
    expect(a).toEqual({ ok: true, token: 'shared-fresh-token', refreshed: true });
    expect(b).toEqual({ ok: true, token: 'shared-fresh-token', refreshed: true });
    expect(c).toEqual({ ok: true, token: 'shared-fresh-token', refreshed: true });
  });

  it('marks connection expired and wipes stored credentials on invalid_grant', async () => {
    seedZeptoOAuth({
      accessToken: 'dead-access',
      refreshToken: 'revoked-refresh',
      expiresInMs: -1000,
    });

    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ error: 'invalid_grant' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      }),
    );

    const res = await ensureFreshBearerToken(TEST_USER, 'zepto', { fetchImpl: fetchMock });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reauthRequired).toBe(true);

    const row = mockStore.get(keyOf(TEST_USER, 'zepto'))!;
    expect(row.status).toBe('expired');
    expect(row.encryptedCredentials).toBeNull();
    expect(row.accountLabel).toBe('+91 ••••••3210');
    expect(await getConnectionTokenMeta(TEST_USER, 'zepto')).toEqual({ hasRefreshToken: false });
  });

  it('keeps using valid token when proactive refresh hits transient 503', async () => {
    seedZeptoOAuth({
      accessToken: 'still-valid-token',
      refreshToken: 'valid-refresh',
      expiresInMs: 60 * 1000,
    });

    const fetchMock = vi.fn(async () => new Response('Unavailable', { status: 503 }));
    const res = await ensureFreshBearerToken(TEST_USER, 'zepto', { fetchImpl: fetchMock });
    expect(res).toEqual({ ok: true, token: 'still-valid-token', refreshed: false });
    expect(mockStore.get(keyOf(TEST_USER, 'zepto'))?.status).toBe('connected');
  });
});

describe('ephemeral OAuth loopback listener', () => {
  afterEach(async () => {
    await closeOAuthLoopbackListener();
  });

  it('captures /callback, ignores unrelated paths, redirects, and shuts down cleanly', async () => {
    const port = 45987;
    const received: Array<{ code: string | null; state: string | null }> = [];
    const armed = await armOAuthLoopbackListener({
      provider: 'zepto',
      redirectUri: `http://127.0.0.1:${port}/callback`,
      frontendBaseUrl: 'http://localhost:5173',
      ttlMs: 10_000,
      onCallback: async ({ code, state }) => {
        received.push({ code, state });
        return {
          ok: true,
          redirectUrl: 'http://localhost:5173/?tab=shop&connected=zepto',
        };
      },
    });

    expect(armed.active).toBe(true);
    expect(armed.callbackMode).toBe('auto');
    expect(isOAuthLoopbackActive()).toBe(true);

    const miss = await fetch(`http://127.0.0.1:${port}/favicon.ico`);
    expect(miss.status).toBe(404);

    const hit = await fetch(`http://127.0.0.1:${port}/callback?code=abc&state=xyz`, {
      redirect: 'manual',
    });
    expect(hit.status).toBe(302);
    expect(hit.headers.get('location')).toBe('http://localhost:5173/?tab=shop&connected=zepto');
    expect(received).toEqual([{ code: 'abc', state: 'xyz' }]);

    await new Promise((r) => setTimeout(r, 550));
    expect(isOAuthLoopbackActive()).toBe(false);
  });
});
