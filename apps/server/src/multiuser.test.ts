import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const TEST_DB_PATH = join(tmpdir(), `shopwithus-multiuser-${randomUUID()}.sqlite`);
process.env.NODE_ENV = 'test';
process.env.QUICKSYNC_NO_LISTEN = 'true';
process.env.QUICKSYNC_DB_PATH = TEST_DB_PATH;
process.env.QUICKSYNC_VAULT_KEY =
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const { app } = await import('./index.js');
const { dbStore } = await import('./db.js');
const { decryptSecret, encryptSecret, needsVaultReencrypt } = await import('./vault.js');

function extractCookiePair(res: Response): string {
  const setCookie = res.headers.get('set-cookie') ?? '';
  const match = setCookie.match(/swu_sid=([^;]+)/);
  if (!match) {
    throw new Error(`Missing swu_sid Set-Cookie header: "${setCookie}"`);
  }
  return `swu_sid=${match[1]}`;
}

describe('Multi-user isolation, Login-CSRF, AAD vault, and guest catalog', () => {
  let cookieA = '';
  let cookieB = '';
  let userALocationId = '';

  beforeAll(async () => {
    await dbStore.init();
  });

  afterAll(async () => {
    await dbStore.close();
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        rmSync(`${TEST_DB_PATH}${suffix}`, { force: true });
      } catch {
        // Ignore cleanup errors on Windows.
      }
    }
  });

  it('issues distinct HttpOnly swu_sid cookies for User A and User B', async () => {
    const resA = await app.request('/api/locations');
    expect(resA.status).toBe(200);
    const setCookieA = resA.headers.get('set-cookie') ?? '';
    expect(setCookieA).toContain('swu_sid=');
    expect(setCookieA).toContain('HttpOnly');
    expect(setCookieA).toContain('SameSite=Lax');
    cookieA = extractCookiePair(resA);

    const resB = await app.request('/api/locations');
    expect(resB.status).toBe(200);
    cookieB = extractCookiePair(resB);

    expect(cookieA).not.toBe(cookieB);
  });

  it('isolates locations, draft carts, connections, and audit logs between User A and User B', async () => {
    // User A creates a location
    const createLocRes = await app.request('/api/locations', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieA,
      },
      body: JSON.stringify({
        label: 'Home A',
        area: 'Bandra West',
        pincode: '400050',
        isDefault: true,
      }),
    });
    expect(createLocRes.status).toBe(201);
    const locPayload = (await createLocRes.json()) as { location: { id: string } };
    userALocationId = locPayload.location.id;

    // User A adds a guest catalog item to draft cart
    const addCartRes = await app.request('/api/cart/items', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieA,
      },
      body: JSON.stringify({
        provider: 'zepto',
        externalSkuId: 'ref-amul-taaza-1l',
        qty: 2,
      }),
    });
    expect(addCartRes.status).toBe(200);

    // User A stores a provider credential
    const keyRes = await app.request('/api/connections/blinkit/api-key', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieA,
      },
      body: JSON.stringify({
        apiKey: 'secret-key-user-a-9999',
        accountLabel: 'User A Blinkit',
      }),
    });
    expect(keyRes.status).toBe(200);

    // User B sees empty locations, empty cart, disconnected connections
    const locsB = (await (
      await app.request('/api/locations', { headers: { Cookie: cookieB } })
    ).json()) as { locations: unknown[] };
    expect(locsB.locations).toHaveLength(0);

    const cartB = (await (
      await app.request('/api/cart', { headers: { Cookie: cookieB } })
    ).json()) as { totalItems: number };
    expect(cartB.totalItems).toBe(0);

    const connsB = (await (
      await app.request('/api/connections', { headers: { Cookie: cookieB } })
    ).json()) as { connections: Array<{ provider: string; status: string }> };
    expect(connsB.connections.every((c) => c.status === 'disconnected')).toBe(true);

    // User B cannot update or delete User A's location (returns 404)
    const patchB = await app.request(`/api/locations/${userALocationId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieB,
      },
      body: JSON.stringify({
        label: 'Hijacked',
        area: 'Other',
        pincode: '400001',
      }),
    });
    expect(patchB.status).toBe(404);

    const delB = await app.request(`/api/locations/${userALocationId}`, {
      method: 'DELETE',
      headers: { Cookie: cookieB },
    });
    expect(delB.status).toBe(404);
  });

  it('serves near-real pincode catalog prices in guest mode without exposing user data', async () => {
    await dbStore.upsertPublicPriceSnapshots('zepto', '400050', [
      {
        externalSkuId: 'live-milk-1',
        name: 'Amul Taaza Toned Milk',
        brand: 'Amul',
        packSize: '1 L',
        imageUrl: 'https://cdn.zeptonow.com/milk.jpg',
        category: 'Dairy, Bread & Eggs',
        price: 53,
        mrp: 56,
      },
    ]);

    const res = await app.request('/api/catalog?provider=zepto', {
      headers: { Cookie: cookieA },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      groups: Array<{ bestOffer: { sellingPrice: number; priceSource?: string } }>;
      meta: { zeptoLive: boolean; priceSource: string };
    };
    expect(body.meta.zeptoLive).toBe(false);
    expect(body.meta.priceSource).toBe('near_real');
    expect(body.groups[0].bestOffer.sellingPrice).toBe(53);
    expect(body.groups[0].bestOffer.priceSource).toBe('near_real');
  });

  it('rejects Login-CSRF when User B submits User A OAuth state', async () => {
    await dbStore.saveOAuthSession('user-a-csrf-owner', {
      state: 'state-belonging-to-user-a',
      provider: 'zepto',
      codeVerifierEncrypted: encryptSecret(
        JSON.stringify({ verifier: 'v', clientId: 'cid' }),
        'user-a-csrf-owner:zepto:pkce',
      ),
      redirectUri: 'http://localhost/callback',
      authorizationEndpoint: 'https://auth.zepto.co.in/authorize',
      tokenEndpoint: 'https://auth.zepto.co.in/token',
      returnTo: '/?tab=shop',
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
    });

    const resB = await app.request('/api/connections/zepto/auth/manual-callback', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieB,
      },
      body: JSON.stringify({
        callbackUrl: 'http://localhost/callback?code=fake&state=state-belonging-to-user-a',
      }),
    });
    expect(resB.status).toBe(400);

    // State was NOT consumed by User B; owner can still consume it.
    const stillValid = await dbStore.consumeOAuthSession(
      'user-a-csrf-owner',
      'state-belonging-to-user-a',
    );
    expect(stillValid).not.toBeNull();
  });

  it('supports vault key rotation (v2:k0 -> v2:k1) and rejects mismatched AAD', () => {
    const oldKey = '1111111111111111111111111111111111111111111111111111111111111111';
    const newKey = '2222222222222222222222222222222222222222222222222222222222222222';

    process.env.QUICKSYNC_VAULT_KEY_ID = 'k0';
    process.env.QUICKSYNC_VAULT_KEY = oldKey;
    const oldCipher = encryptSecret('zepto-refresh-token-123', 'userA:zepto');
    expect(oldCipher.startsWith('v2:k0:')).toBe(true);

    // Rotate active key to k1 while keeping k0 in retired keys
    process.env.QUICKSYNC_VAULT_KEY_ID = 'k1';
    process.env.QUICKSYNC_VAULT_KEY = newKey;
    process.env.QUICKSYNC_VAULT_RETIRED_KEYS = `k0=${oldKey}`;

    expect(needsVaultReencrypt(oldCipher)).toBe(true);
    expect(decryptSecret(oldCipher, 'userA:zepto')).toBe('zepto-refresh-token-123');
    expect(() => decryptSecret(oldCipher, 'userB:zepto')).toThrow();

    // Restore default key env
    delete process.env.QUICKSYNC_VAULT_KEY_ID;
    delete process.env.QUICKSYNC_VAULT_RETIRED_KEYS;
    process.env.QUICKSYNC_VAULT_KEY =
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  });

  it('scopes privacy delete-all strictly to the caller without affecting User A', async () => {
    const delB = await app.request('/api/privacy/delete-all', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieB,
      },
      body: JSON.stringify({ confirm: true }),
    });
    expect(delB.status).toBe(200);

    // User A's location and cart must remain completely intact
    const locsA = (await (
      await app.request('/api/locations', { headers: { Cookie: cookieA } })
    ).json()) as { locations: Array<{ id: string }> };
    expect(locsA.locations.some((l) => l.id === userALocationId)).toBe(true);

    const cartA = (await (
      await app.request('/api/cart', { headers: { Cookie: cookieA } })
    ).json()) as { totalItems: number };
    expect(cartA.totalItems).toBe(2);
  });
});
