import crypto from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  CartDiffEntry,
  computeBill,
  computeDiscountPct,
  computeUnitPrice,
  DraftCartItem,
  INSTAMART_CATEGORIES,
  PROVIDER_META,
  ProductGroup,
  ProductOffer,
  ProviderId,
  RemoteCartLineItem,
  RemoteCartSnapshot,
  StockStatus,
  ZeptoOrderResult,
  ZeptoPaymentMethodId,
  ZeptoPaymentMethodsResponse,
  ZeptoPaymentStatusResult,
} from '@quicksync/shared';
import { z } from 'zod';
import { config } from './config.js';
import { dbStore } from './db.js';
import {
  type LiveCatalogResult,
  type OAuthCallbackResult,
  type OAuthStartResult,
  ReauthRequiredError,
  sanitizeReturnToPath,
  type ZeptoLocationSyncResult,
} from './mcpClient.js';
import { logAudit } from './policy.js';
import type { ProviderCartAdapter } from './syncEngine.js';
import { decryptSecret, encryptSecret, maskSecret, needsVaultReencrypt } from './vault.js';

const PROVIDER: ProviderId = 'instamart';
const FETCH_TIMEOUT_MS = 10_000;
const OAUTH_SESSION_TTL_MS = 10 * 60_000;
const REFRESH_SKEW_MS = 5 * 60_000;
const LIVE_CATALOG_CACHE_TTL_MS = 30_000;
const ALL_VIEW_PAGE_SIZE = 70;

const TokenResponseSchema = z.object({
  access_token: z.string().min(1),
  token_type: z.string().default('Bearer'),
  expires_in: z.number().positive().optional(),
  refresh_token: z.string().min(1).optional(),
  scope: z.string().optional(),
});

export interface StoredInstamartCredentials {
  accessToken: string;
  refreshToken?: string;
  tokenType: string;
  scope?: string;
  clientId: string;
  tokenEndpoint: string;
  obtainedAt: string;
  expiresAt: string | null;
}

interface StoredPkcePayload {
  codeVerifier: string;
  clientId: string;
  scope?: string | null;
}

export interface InstamartAddress {
  id: string;
  label?: string;
  address?: string;
  pincode?: string;
}

interface OAuthAuthorizationMetadata {
  issuer?: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint?: string;
  scopes_supported?: string[];
}

export class InstamartMcpError extends Error {
  public readonly statusCode: number;

  constructor(message: string, statusCode = 502) {
    super(message);
    this.name = 'InstamartMcpError';
    this.statusCode = statusCode;
  }
}

const INSTAMART_CATEGORY_QUERIES: Record<string, string[]> = {
  'fresh produce & herbs': ['tomato', 'onion', 'avocado', 'broccoli', 'mint', 'kiwi'],
  'milk, cheese & bakery': ['milk', 'paneer', 'cheese', 'curd', 'bread', 'eggs'],
  'grains, pulses & oils': ['atta', 'basmati rice', 'toor dal', 'olive oil', 'ghee', 'quinoa'],
  'spices, nuts & seeds': ['garam masala', 'almonds', 'cashews', 'walnuts', 'chia seeds', 'haldi'],
  'morning cereals & noodles': ['muesli', 'oats', 'cup noodles', 'ramen', 'idli mix', 'granola'],
  'chips, namkeen & popcorn': ['pringles', 'doritos', 'bhujia', 'popcorn', 'nachos', 'makhana'],
  'sodas, energy & fruit drinks': ['red bull', 'tonic water', 'mango juice', 'orange juice', 'gatorade', 'limca'],
  'gourmet coffee & teas': ['ground coffee', 'cold brew', 'green tea', 'masala chai', 'instant coffee'],
  'chocolates, mithai & ice cream': ['dark chocolate', 'ferrero rocher', 'ice cream', 'gulab jamun', 'kaju katli'],
  'dips, jams & condiments': ['garlic dip', 'soy sauce', 'peanut butter', 'nutella', 'pasta sauce', 'ketchup'],
  'home hygiene & laundry': ['detergent', 'dishwash gel', 'floor cleaner', 'toilet cleaner', 'kitchen towel'],
  'skin, hair & grooming': ['skin cleanser', 'sunscreen', 'shampoo', 'body lotion', 'toothpaste', 'mouthwash'],
  'mom, baby & diapers': ['pampers diapers', 'baby wipes', 'cerelac', 'baby lotion', 'baby wash'],
  'meats, seafood & frozen': ['chicken curry cut', 'prawns', 'chicken keema', 'french fries', 'nuggets', 'frozen peas'],
};

const liveCatalogCache = new Map<
  string,
  {
    groups: ProductGroup[];
    categories: string[];
    categoryCounts: Record<string, number>;
    partialFailures: number;
    rateLimited: boolean;
    fetchedAt: number;
    addressLabel: string | null;
    postalCode: string | null;
    zeptoSavedPostalCode: string | null;
    pincodeMismatch: boolean;
    pincodeMessage: string | null;
  }
>();

const liveOfferCache = new Map<string, ProductOffer>();

function offerCacheKey(userId: string, skuId: string): string {
  return `${userId}:${PROVIDER}:${skuId}`;
}

function getAadContext(userId: string): string {
  return `${userId}:${PROVIDER}`;
}

function getPkceAadContext(userId: string): string {
  return `${userId}:${PROVIDER}:pkce`;
}

function getPortalHint(): string {
  return config.instamartPortalUrl ?? 'https://mcp.swiggy.com/im';
}

function getInstamartRedirectUri(): string {
  return (
    config.instamartRedirectUri ??
    `${config.publicBaseUrl}/api/connections/${PROVIDER}/auth/callback`
  );
}

function formatInstamartError(err: unknown): InstamartMcpError {
  const rawMessage = err instanceof Error ? err.message : String(err);
  const errCode =
    err && typeof err === 'object' && 'code' in err
      ? (err as { code?: number }).code
      : undefined;
  const looksLikeHtml = /<!doctype\s+html|<html[\s>]/i.test(rawMessage);

  if (
    errCode === 403 ||
    /\b403\b|forbidden|access[_ ]denied|not authorized/i.test(rawMessage) ||
    (looksLikeHtml && /error posting to endpoint/i.test(rawMessage))
  ) {
    return new InstamartMcpError(
      'Swiggy Instamart blocked the live request (access denied / HTTP 403 from CloudFront). Showing Instamart catalog items instead — verify MCP access is enabled for your account.',
      403,
    );
  }
  if (errCode === 401 || /\b401\b|unauthorized|invalid_token|expired/i.test(rawMessage)) {
    return new InstamartMcpError(
      'Your Swiggy Instamart session expired. Please sign in again.',
      401,
    );
  }
  if (looksLikeHtml) {
    return new InstamartMcpError(
      'Swiggy Instamart returned an HTML error page instead of live catalog data. Showing catalog items instead.',
      502,
    );
  }
  const cleanMessage = rawMessage.replace(/\s+/g, ' ').trim().slice(0, 240);
  return new InstamartMcpError(cleanMessage || 'Instamart request failed.', 502);
}

function generatePkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto
    .createHash('sha256')
    .update(codeVerifier, 'ascii')
    .digest('base64url');
  return { codeVerifier, codeChallenge };
}

function generateOAuthState(): string {
  return crypto.randomBytes(24).toString('base64url');
}

async function fetchWithTimeout(url: string, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Discovers OAuth 2.1 authorization server metadata per RFC 8414 (from GroceryApp).
 */
async function discoverInstamartOAuthMetadata(mcpUrl: string): Promise<OAuthAuthorizationMetadata> {
  const parsed = new URL(mcpUrl);
  const candidates = [
    `${parsed.origin}/.well-known/oauth-authorization-server`,
    `${parsed.origin}/.well-known/oauth-authorization-server${parsed.pathname.replace(/\/+$/, '')}`,
  ];

  let lastStatus = 0;
  for (const candidate of candidates) {
    try {
      const response = await fetchWithTimeout(candidate, {
        headers: { Accept: 'application/json' },
      });
      lastStatus = response.status;
      if (response.status === 403) {
        throw new InstamartMcpError(
          `OAuth discovery returned HTTP 403. Verify access at ${getPortalHint()}.`,
          403,
        );
      }
      if (!response.ok) continue;

      const body = (await response.json()) as Partial<OAuthAuthorizationMetadata>;
      if (body.authorization_endpoint && body.token_endpoint) {
        return {
          issuer: body.issuer,
          authorization_endpoint: body.authorization_endpoint,
          token_endpoint: body.token_endpoint,
          registration_endpoint: body.registration_endpoint,
          scopes_supported: body.scopes_supported,
        };
      }
    } catch (err) {
      if (err instanceof InstamartMcpError) throw err;
    }
  }

  throw new InstamartMcpError(
    `Unable to discover Instamart OAuth metadata (last HTTP status: ${lastStatus || 'network error'}).`,
    502,
  );
}

/**
 * Registers a public PKCE OAuth client via RFC 7591 Dynamic Client Registration (from GroceryApp).
 */
async function registerInstamartDynamicClient(
  registrationEndpoint: string,
  redirectUri: string,
): Promise<{ ok: true; clientId: string } | { ok: false; error: string }> {
  try {
    const response = await fetchWithTimeout(registrationEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        client_name: 'ShopWithUs',
        redirect_uris: [redirectUri],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      }),
    });

    if (response.status === 403) {
      return {
        ok: false,
        error: `Dynamic client registration returned HTTP 403 for ${redirectUri}.`,
      };
    }
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      return {
        ok: false,
        error: `Dynamic client registration failed (HTTP ${response.status})${text ? `: ${text.slice(0, 180)}` : ''}.`,
      };
    }

    const data = (await response.json()) as { client_id?: string };
    if (!data.client_id) {
      return { ok: false, error: 'Registration response did not include client_id.' };
    }
    return { ok: true, clientId: data.client_id };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Dynamic client registration request failed.',
    };
  }
}

async function readCredentials(userId: string): Promise<StoredInstamartCredentials | null> {
  const row = await dbStore.getRawEncryptedCredentials(userId, PROVIDER);
  if (!row?.encryptedCredentials) return null;
  try {
    const raw = decryptSecret(row.encryptedCredentials, getAadContext(userId));
    const parsed = JSON.parse(raw) as StoredInstamartCredentials;
    if (!parsed.accessToken) return null;
    if (needsVaultReencrypt(row.encryptedCredentials)) {
      await saveCredentials(userId, parsed, `Instamart (${maskSecret(parsed.clientId)})`);
    }
    return parsed;
  } catch {
    return null;
  }
}

async function saveCredentials(
  userId: string,
  creds: StoredInstamartCredentials,
  accountLabel: string,
): Promise<void> {
  const encrypted = encryptSecret(JSON.stringify(creds), getAadContext(userId));
  await dbStore.storeProviderEncryptedCredentials(
    userId,
    PROVIDER,
    encrypted,
    accountLabel,
    creds.expiresAt,
  );
}

export function clearInstamartCatalogCache(userId: string): void {
  for (const key of liveCatalogCache.keys()) {
    if (key.startsWith(`${userId}:`)) {
      liveCatalogCache.delete(key);
    }
  }
  for (const key of liveOfferCache.keys()) {
    if (key.startsWith(`${userId}:${PROVIDER}:`)) {
      liveOfferCache.delete(key);
    }
  }
}

export async function getInstamartTokenMeta(userId: string): Promise<{ hasRefreshToken: boolean }> {
  const creds = await readCredentials(userId);
  return { hasRefreshToken: Boolean(creds?.refreshToken) };
}

export async function startInstamartOAuth(
  userId: string,
  options?: { mobileNumber?: string; returnTo?: string | null },
): Promise<OAuthStartResult> {
  const mcpUrl = config.instamartMcpUrl;
  const redirectUri = getInstamartRedirectUri();

  let metadata: OAuthAuthorizationMetadata;
  try {
    metadata = await discoverInstamartOAuthMetadata(mcpUrl);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to reach Instamart OAuth discovery.';
    await logAudit(userId, {
      provider: PROVIDER,
      action: 'instamart.oauth.discovery_failed',
      policyDecision: 'info',
      summary: `Instamart OAuth discovery unavailable: ${message}`,
    });
    return {
      mode: 'discovery_unavailable',
      provider: PROVIDER,
      mcpEndpoint: mcpUrl,
      redirectUri,
      authorizationUrl: null,
      state: null,
      expiresAt: null,
      error: message,
      instructions: [
        'Unable to reach Swiggy Instamart OAuth discovery endpoint.',
        `Verify INSTAMART_MCP_URL (${mcpUrl}) is accessible and retry.`,
      ],
    };
  }

  let clientId = config.instamartClientId;
  let dcrError: string | undefined;
  if (!clientId) {
    if (!metadata.registration_endpoint) {
      return {
        mode: 'setup_required',
        provider: PROVIDER,
        mcpEndpoint: mcpUrl,
        redirectUri,
        authorizationUrl: null,
        state: null,
        expiresAt: null,
        instructions: [
          `Set INSTAMART_CLIENT_ID in your server environment (.env) for ${mcpUrl}.`,
          `Ensure redirect URI (${redirectUri}) is allowed.`,
        ],
      };
    }
    const dcr = await registerInstamartDynamicClient(metadata.registration_endpoint, redirectUri);
    if (dcr.ok) {
      clientId = dcr.clientId;
      await logAudit(userId, {
        provider: PROVIDER,
        action: 'instamart.oauth.dcr_registered',
        policyDecision: 'info',
        summary: 'Registered dynamic OAuth 2.1 client with Swiggy Instamart (RFC 7591).',
        details: { registrationEndpoint: metadata.registration_endpoint, redirectUri },
      });
    } else {
      dcrError = dcr.error;
      await logAudit(userId, {
        provider: PROVIDER,
        action: 'instamart.oauth.dcr_failed',
        policyDecision: 'info',
        summary: `Instamart dynamic client registration failed: ${dcr.error}`,
      });
    }
  }

  if (!clientId) {
    return {
      mode: 'setup_required',
      provider: PROVIDER,
      mcpEndpoint: mcpUrl,
      redirectUri,
      authorizationUrl: null,
      state: null,
      expiresAt: null,
      ...(dcrError ? { error: dcrError } : {}),
      instructions: [
        ...(dcrError ? [`Dynamic client registration failed: ${dcrError}`] : []),
        `Ensure redirect URI (${redirectUri}) is whitelisted with Swiggy Instamart.`,
        'If using a static client, set INSTAMART_CLIENT_ID in your server environment (.env) and restart.',
      ],
    };
  }

  const { codeVerifier, codeChallenge } = generatePkcePair();
  const state = generateOAuthState();
  const createdAt = new Date();
  const expiresAt = new Date(createdAt.getTime() + OAUTH_SESSION_TTL_MS);
  const safeReturnTo = sanitizeReturnToPath(options?.returnTo);

  const payload: StoredPkcePayload = {
    codeVerifier,
    clientId,
    scope: metadata.scopes_supported?.join(' ') ?? null,
  };

  await dbStore.saveOAuthSession(userId, {
    state,
    provider: PROVIDER,
    codeVerifierEncrypted: encryptSecret(JSON.stringify(payload), getPkceAadContext(userId)),
    redirectUri,
    authorizationEndpoint: metadata.authorization_endpoint,
    tokenEndpoint: metadata.token_endpoint,
    returnTo: safeReturnTo,
    expiresAt: expiresAt.toISOString(),
  });

  const authUrl = new URL(metadata.authorization_endpoint);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('client_id', clientId);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('state', state);
  authUrl.searchParams.set('code_challenge', codeChallenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  if (metadata.scopes_supported && metadata.scopes_supported.length > 0) {
    authUrl.searchParams.set('scope', metadata.scopes_supported.join(' '));
  }

  await logAudit(userId, {
    provider: PROVIDER,
    action: 'instamart.oauth.started',
    policyDecision: 'info',
    summary: 'Started Swiggy Instamart OAuth 2.1 PKCE sign-in flow.',
    details: { redirectUri, mcpEndpoint: mcpUrl },
  });

  return {
    mode: 'ready',
    provider: PROVIDER,
    mcpEndpoint: mcpUrl,
    redirectUri,
    authorizationUrl: authUrl.toString(),
    state,
    expiresAt: expiresAt.toISOString(),
    instructions: ['Complete sign-in on Swiggy Instamart to return to ShopWithUs.'],
  };
}

export async function handleInstamartOAuthCallback(
  userId: string,
  code: string,
  state: string,
): Promise<OAuthCallbackResult> {
  const session = await dbStore.consumeOAuthSession(userId, state);
  if (!session || session.provider !== PROVIDER) {
    await logAudit(userId, {
      provider: PROVIDER,
      action: 'instamart.oauth.callback_invalid_state',
      policyDecision: 'denied',
      summary: 'Rejected Instamart OAuth callback due to missing, expired, or mismatched PKCE state.',
    });
    return {
      ok: false,
      statusCode: 400,
      error: 'Invalid or expired OAuth state. Please try signing in again.',
    };
  }

  if (!session.tokenEndpoint) {
    return { ok: false, statusCode: 400, error: 'Missing Instamart token endpoint.' };
  }

  let pkcePayload: StoredPkcePayload;
  try {
    pkcePayload = JSON.parse(
      decryptSecret(session.codeVerifierEncrypted, getPkceAadContext(userId)),
    ) as StoredPkcePayload;
  } catch {
    return {
      ok: false,
      statusCode: 400,
      error: 'Stored PKCE verifier could not be decrypted. Please retry sign-in.',
    };
  }

  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: session.redirectUri,
    client_id: pkcePayload.clientId,
    code_verifier: pkcePayload.codeVerifier,
  });

  try {
    const response = await fetchWithTimeout(session.tokenEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: body.toString(),
    });

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      return {
        ok: false,
        statusCode: response.status === 403 ? 401 : 502,
        error: `Instamart token exchange failed (HTTP ${response.status})${text ? `: ${text.slice(0, 160)}` : ''}.`,
      };
    }

    const parsedToken = TokenResponseSchema.safeParse(await response.json());
    if (!parsedToken.success) {
      return {
        ok: false,
        statusCode: 502,
        error: 'Instamart token endpoint did not return a valid access token.',
      };
    }

    const now = Date.now();
    const expiresAt = parsedToken.data.expires_in
      ? new Date(now + parsedToken.data.expires_in * 1000).toISOString()
      : null;

    const creds: StoredInstamartCredentials = {
      accessToken: parsedToken.data.access_token,
      refreshToken: parsedToken.data.refresh_token,
      tokenType: parsedToken.data.token_type,
      scope: parsedToken.data.scope ?? pkcePayload.scope ?? undefined,
      clientId: pkcePayload.clientId,
      tokenEndpoint: session.tokenEndpoint,
      obtainedAt: new Date(now).toISOString(),
      expiresAt,
    };

    const accountLabel = `Instamart (${maskSecret(pkcePayload.clientId)})`;
    await saveCredentials(userId, creds, accountLabel);
    clearInstamartCatalogCache(userId);

    const connection = await dbStore.getProviderConnection(userId, PROVIDER);
    await logAudit(userId, {
      provider: PROVIDER,
      action: 'instamart.oauth.connected',
      policyDecision: 'info',
      summary: `Connected Swiggy Instamart account (${accountLabel}).`,
    });

    return {
      ok: true,
      statusCode: 200,
      connection,
      tokenType: creds.tokenType,
      scope: creds.scope ?? null,
      expiresAt,
      returnTo: session.returnTo ?? null,
    };
  } catch (err) {
    return {
      ok: false,
      statusCode: 502,
      error: err instanceof Error ? err.message : 'Instamart token exchange failed.',
    };
  }
}

async function refreshInstamartCredentials(
  userId: string,
  existing: StoredInstamartCredentials,
): Promise<StoredInstamartCredentials> {
  if (!existing.refreshToken || !existing.tokenEndpoint) {
    throw new ReauthRequiredError(
      PROVIDER,
      'Your Swiggy Instamart session expired. Please sign in again.',
    );
  }

  const lock = await dbStore.acquireRefreshLock(userId, PROVIDER, 15_000);
  try {
    const latest = await readCredentials(userId);
    if (
      latest &&
      latest.expiresAt &&
      Date.parse(latest.expiresAt) - Date.now() > REFRESH_SKEW_MS
    ) {
      return latest;
    }

    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: latest?.refreshToken ?? existing.refreshToken,
      client_id: existing.clientId,
    });

    const response = await fetchWithTimeout(existing.tokenEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: body.toString(),
    });

    if (!response.ok) {
      await dbStore.markProviderExpired(userId, PROVIDER);
      throw new ReauthRequiredError(
        PROVIDER,
        'Your Swiggy Instamart session expired. Please sign in again.',
      );
    }

    const parsed = TokenResponseSchema.safeParse(await response.json());
    if (!parsed.success) {
      throw new ReauthRequiredError(
        PROVIDER,
        'Swiggy Instamart refresh response was invalid. Please sign in again.',
      );
    }

    const now = Date.now();
    const updated: StoredInstamartCredentials = {
      ...existing,
      accessToken: parsed.data.access_token,
      refreshToken: parsed.data.refresh_token ?? existing.refreshToken,
      tokenType: parsed.data.token_type,
      scope: parsed.data.scope ?? existing.scope,
      obtainedAt: new Date(now).toISOString(),
      expiresAt: parsed.data.expires_in
        ? new Date(now + parsed.data.expires_in * 1000).toISOString()
        : null,
    };
    await saveCredentials(userId, updated, `Instamart (${maskSecret(updated.clientId)})`);
    return updated;
  } finally {
    if (lock) {
      await dbStore.releaseRefreshLock(userId, PROVIDER, lock).catch(() => {});
    }
  }
}

async function ensureFreshInstamartCredentials(userId: string): Promise<StoredInstamartCredentials> {
  const creds = await readCredentials(userId);
  if (!creds) {
    throw new ReauthRequiredError(
      PROVIDER,
      'Swiggy Instamart is not connected. Please sign in.',
    );
  }
  if (creds.expiresAt && Date.parse(creds.expiresAt) - Date.now() <= REFRESH_SKEW_MS) {
    return refreshInstamartCredentials(userId, creds);
  }
  return creds;
}

export async function revokeInstamartTokenRemote(
  userId: string,
): Promise<{ attempted: boolean; revoked: boolean; detail: string }> {
  clearInstamartCatalogCache(userId);
  const creds = await readCredentials(userId);
  if (!creds) {
    return { attempted: false, revoked: false, detail: 'No stored Instamart token.' };
  }
  return {
    attempted: false,
    revoked: false,
    detail: 'Cleared encrypted Instamart session locally.',
  };
}

/**
 * Safely resolves an image URL or relative image ID from live Instamart MCP responses (from GroceryApp).
 * Rejects non-http(s) schemes (e.g. javascript:, data:) and never hardcodes CDN hosts.
 */
export function resolveInstamartImageUrl(
  raw: Record<string, unknown>,
  imageBaseUrl: string | undefined = config.instamartImageBaseUrl,
): string | null {
  const candidate =
    raw.imageUrl ?? raw.image_url ?? raw.image ?? raw.imageId ?? raw.cloudinaryId;
  if (typeof candidate !== 'string') return null;
  const trimmed = candidate.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
    try {
      const parsed = new URL(trimmed);
      return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : null;
    } catch {
      return null;
    }
  }

  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    return null;
  }

  if (!imageBaseUrl) return null;
  const base = imageBaseUrl.replace(/\/+$/, '');
  const rel = trimmed.replace(/^\/+/, '');
  try {
    const joined = new URL(`${base}/${rel}`);
    return joined.protocol === 'https:' || joined.protocol === 'http:' ? joined.toString() : null;
  } catch {
    return null;
  }
}

function parseToolResultJson(result: unknown): unknown {
  if (!result || typeof result !== 'object') return result;
  const content = (result as { content?: unknown }).content;
  if (Array.isArray(content)) {
    const textBlock = content.find(
      (entry): entry is { type: 'text'; text: string } =>
        Boolean(entry && typeof entry === 'object' && (entry as { type?: string }).type === 'text'),
    );
    if (textBlock && typeof textBlock.text === 'string') {
      try {
        return JSON.parse(textBlock.text);
      } catch {
        return { text: textBlock.text };
      }
    }
  }
  return result;
}

async function withInstamartMcpClient<T>(
  userId: string,
  operation: (client: Client) => Promise<T>,
): Promise<T> {
  const creds = await ensureFreshInstamartCredentials(userId);
  const transport = new StreamableHTTPClientTransport(new URL(config.instamartMcpUrl), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${creds.accessToken}`,
      },
    },
  });

  const client = new Client({
    name: 'ShopWithUs',
    version: '1.0.0',
  });

  try {
    await client.connect(transport);
    return await operation(client);
  } catch (err) {
    throw formatInstamartError(err);
  } finally {
    await client.close().catch(() => undefined);
  }
}

async function resolveInstamartAddress(
  userId: string,
  client: Client,
): Promise<{
  address: InstamartAddress;
  defaultPincode: string | null;
  pincodeMismatch: boolean;
  pincodeMessage: string | null;
}> {
  const raw = await client.callTool({ name: 'get_addresses', arguments: {} });
  const parsed = parseToolResultJson(raw);
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { addresses?: unknown }).addresses)
      ? (parsed as { addresses: unknown[] }).addresses
      : [];

  const addresses: InstamartAddress[] = list
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      id: String(item.id ?? item.addressId ?? ''),
      label: item.label ? String(item.label) : undefined,
      address: item.address ? String(item.address) : undefined,
      pincode: item.pincode ? String(item.pincode) : undefined,
    }))
    .filter((addr) => addr.id.length > 0);

  if (addresses.length === 0) {
    throw new InstamartMcpError('No delivery addresses found in your Swiggy Instamart account.', 400);
  }

  const defaultLoc = await dbStore.getDefaultLocation(userId);
  const defaultPincode = defaultLoc?.pincode?.trim() || null;
  const matched = defaultPincode
    ? addresses.find((a) => (a.pincode ?? '').trim() === defaultPincode)
    : undefined;
  const chosen = matched ?? addresses[0];
  const pincodeMismatch = Boolean(
    defaultPincode && chosen.pincode && chosen.pincode.trim() !== defaultPincode,
  );

  return {
    address: chosen,
    defaultPincode,
    pincodeMismatch,
    pincodeMessage: pincodeMismatch
      ? `Your selected pincode (${defaultPincode}) differs from your Instamart saved address pincode (${chosen.pincode}).`
      : null,
  };
}

function inferInstamartCategoryFromQuery(query: string): string {
  const q = query.trim().toLowerCase();
  for (const [catKey, keywords] of Object.entries(INSTAMART_CATEGORY_QUERIES)) {
    if (keywords.some((kw) => q.includes(kw) || kw.includes(q))) {
      const exact = INSTAMART_CATEGORIES.find((c) => c.toLowerCase() === catKey);
      if (exact) return exact;
    }
  }
  return INSTAMART_CATEGORIES[0];
}

function chunkList<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

function normalizeInstamartProduct(
  entry: Record<string, unknown>,
  fallbackCategory: string,
): ProductGroup | null {
  const skuId = String(entry.skuId ?? entry.id ?? entry.productId ?? entry.variantId ?? '').trim();
  const name = String(entry.name ?? entry.title ?? '').trim();
  if (!skuId || !name) return null;

  const brand = String(entry.brand ?? 'Instamart').trim();
  const packSize = String(entry.packSize ?? entry.weight ?? entry.quantity ?? '1 unit').trim();
  const sellingPrice = Number(entry.sellingPrice ?? entry.price ?? entry.offerPrice ?? 0);
  const mrp = Math.max(sellingPrice, Number(entry.mrp ?? sellingPrice));
  const unit = computeUnitPrice(sellingPrice, packSize);
  const imageUrl =
    resolveInstamartImageUrl(entry) ?? `/sku-art/${encodeURIComponent(`im-${skuId}`)}.svg`;
  const rawStock = entry.inStock ?? entry.available ?? true;
  const stockStatus: StockStatus = rawStock === false ? 'out_of_stock' : 'in_stock';
  const now = new Date().toISOString();

  const offer: ProductOffer = {
    id: `${PROVIDER}-${skuId}`,
    provider: PROVIDER,
    externalSkuId: skuId,
    canonicalGroupId: `${PROVIDER}-${skuId}`,
    name,
    brand,
    category: fallbackCategory,
    packSize,
    unitLabel: unit.unitLabel,
    unitPrice: unit.unitPrice,
    mrp,
    sellingPrice,
    discountPct: computeDiscountPct(mrp, sellingPrice),
    stockStatus,
    availableQty: null,
    maxPurchasableQty: 10,
    lowStockLabel: null,
    etaMinutes: PROVIDER_META[PROVIDER].baseEtaMinutes,
    imageUrl,
    deepLinkUrl: config.instamartCheckoutUrl,
    sourceType: 'live_mcp',
    priceSource: 'live',
    priceUpdatedAt: now,
    fetchedAt: now,
    externalMeta: {
      productVariantId: skuId,
      storeProductId: skuId,
      pricePaisa: Math.round(sellingPrice * 100),
      mrpPaisa: Math.round(mrp * 100),
    },
  };

  return {
    canonicalGroupId: offer.canonicalGroupId,
    name: offer.name,
    brand: offer.brand,
    category: offer.category,
    packSize: offer.packSize,
    imageUrl: offer.imageUrl,
    offers: [offer],
    bestOffer: offer,
    unitPriceBest: { price: offer.unitPrice, unitLabel: offer.unitLabel },
  };
}

export async function searchLiveInstamartCatalog(
  userId: string,
  params: { q?: string; category?: string; page?: number },
): Promise<LiveCatalogResult> {
  const q = (params.q ?? '').trim();
  const category = (params.category ?? '').trim();
  const page = Math.max(0, params.page ?? 0);
  const cacheKey = `${userId}:${q.toLowerCase()}::${category.toLowerCase()}`;

  const cached = liveCatalogCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < LIVE_CATALOG_CACHE_TTL_MS) {
    const start = page * ALL_VIEW_PAGE_SIZE;
    const sliced = q || category ? cached.groups : cached.groups.slice(start, start + ALL_VIEW_PAGE_SIZE);
    return {
      groups: sliced,
      categories: cached.categories,
      categoryCounts: cached.categoryCounts,
      page,
      hasMore: !q && !category && start + ALL_VIEW_PAGE_SIZE < cached.groups.length,
      partialFailures: cached.partialFailures,
      rateLimited: cached.rateLimited,
      addressLabel: cached.addressLabel,
      postalCode: cached.postalCode,
      zeptoSavedPostalCode: cached.zeptoSavedPostalCode,
      pincodeMismatch: cached.pincodeMismatch,
      pincodeMessage: cached.pincodeMessage,
    };
  }

  return withInstamartMcpClient(userId, async (client) => {
    const addrInfo = await resolveInstamartAddress(userId, client);
    const queries: string[] = q
      ? [q]
      : category && category.toLowerCase() !== 'all'
        ? INSTAMART_CATEGORY_QUERIES[category.toLowerCase()] ?? [category]
        : Object.values(INSTAMART_CATEGORY_QUERIES).flat().slice(0, 14);

    const collected: ProductGroup[] = [];
    let partialFailures = 0;

    for (const batch of chunkList(queries, 4)) {
      const results = await Promise.allSettled(
        batch.map(async (query) => {
          const raw = await client.callTool({
            name: 'search_products',
            arguments: { addressId: addrInfo.address.id, query },
          });
          const parsed = parseToolResultJson(raw) as Record<string, unknown> | null;
          const items = Array.isArray(parsed?.products)
            ? parsed.products
            : Array.isArray(parsed?.items)
              ? parsed.items
              : Array.isArray(parsed)
                ? parsed
                : [];
          const fallbackCat =
            category && category.toLowerCase() !== 'all'
              ? category
              : inferInstamartCategoryFromQuery(query);
          return items
            .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
            .map((entry) => normalizeInstamartProduct(entry, fallbackCat))
            .filter((g): g is ProductGroup => Boolean(g));
        }),
      );

      for (const r of results) {
        if (r.status === 'fulfilled') collected.push(...r.value);
        else partialFailures += 1;
      }
    }

    const seenSkus = new Set<string>();
    const seenNameInCat = new Set<string>();
    const seenImageInCat = new Set<string>();
    const deduped = collected.filter((g) => {
      if (seenSkus.has(g.canonicalGroupId)) return false;
      const catKey = (g.category ?? '').trim().toLowerCase();
      const normName = (g.name ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
      const nameKey = normName ? `${catKey}::${normName}` : '';
      if (nameKey && seenNameInCat.has(nameKey)) return false;
      const normImg = (g.bestOffer?.imageUrl || g.imageUrl || '').trim();
      const imgKey = normImg ? `${catKey}::${normImg}` : '';
      if (imgKey && seenImageInCat.has(imgKey)) return false;
      seenSkus.add(g.canonicalGroupId);
      if (nameKey) seenNameInCat.add(nameKey);
      if (imgKey) seenImageInCat.add(imgKey);
      return true;
    });

    const categoryCounts: Record<string, number> = {};
    for (const g of deduped) {
      liveOfferCache.set(offerCacheKey(userId, g.bestOffer.externalSkuId), g.bestOffer);
      categoryCounts[g.category] = (categoryCounts[g.category] ?? 0) + 1;
    }

    const categories = [...INSTAMART_CATEGORIES];
    const snapshotPincode = addrInfo.defaultPincode ?? addrInfo.address.pincode ?? null;
    if (snapshotPincode && deduped.length > 0) {
      const publicItems = deduped.slice(0, 60).map((g) => ({
        externalSkuId: g.bestOffer.externalSkuId,
        name: g.name,
        brand: g.brand,
        packSize: g.packSize,
        imageUrl: g.imageUrl,
        category: g.category,
        price: g.bestOffer.sellingPrice,
        mrp: g.bestOffer.mrp,
      }));
      void dbStore.upsertPublicPriceSnapshots(PROVIDER, snapshotPincode, publicItems).catch(() => {});
    }

    liveCatalogCache.set(cacheKey, {
      groups: deduped,
      categories,
      categoryCounts,
      partialFailures,
      rateLimited: false,
      fetchedAt: Date.now(),
      addressLabel: addrInfo.address.label ?? addrInfo.address.address ?? null,
      postalCode: addrInfo.defaultPincode ?? addrInfo.address.pincode ?? null,
      zeptoSavedPostalCode: addrInfo.address.pincode ?? null,
      pincodeMismatch: addrInfo.pincodeMismatch,
      pincodeMessage: addrInfo.pincodeMessage,
    });

    const start = page * ALL_VIEW_PAGE_SIZE;
    const sliced = q || category ? deduped : deduped.slice(start, start + ALL_VIEW_PAGE_SIZE);
    return {
      groups: sliced,
      categories,
      categoryCounts,
      page,
      hasMore: !q && !category && start + ALL_VIEW_PAGE_SIZE < deduped.length,
      partialFailures,
      rateLimited: false,
      addressLabel: addrInfo.address.label ?? addrInfo.address.address ?? null,
      postalCode: addrInfo.defaultPincode ?? addrInfo.address.pincode ?? null,
      zeptoSavedPostalCode: addrInfo.address.pincode ?? null,
      pincodeMismatch: addrInfo.pincodeMismatch,
      pincodeMessage: addrInfo.pincodeMessage,
    };
  });
}

export async function syncInstamartLocationPreference(
  userId: string,
): Promise<ZeptoLocationSyncResult> {
  return withInstamartMcpClient(userId, async (client) => {
    const info = await resolveInstamartAddress(userId, client);
    return {
      status: info.pincodeMismatch ? 'mismatch' : 'matched',
      userPincode: info.defaultPincode,
      zeptoSavedPostalCode: info.address.pincode ?? null,
      zeptoAddressLabel: info.address.label ?? info.address.address ?? null,
      pincodeMismatch: info.pincodeMismatch,
      message: info.pincodeMessage ?? 'Instamart delivery address verified.',
    };
  });
}

export class InstamartCartAdapter implements ProviderCartAdapter {
  readonly provider: ProviderId = PROVIDER;

  constructor(private readonly userId: string) {}

  async fetchRemoteCart(draftItems: DraftCartItem[] = []): Promise<RemoteCartSnapshot | null> {
    return withInstamartMcpClient(this.userId, async (client) => {
      const addr = await resolveInstamartAddress(this.userId, client);
      const raw = await client.callTool({
        name: 'get_cart',
        arguments: { addressId: addr.address.id },
      });
      const parsed = parseToolResultJson(raw) as Record<string, unknown> | null;
      const list = Array.isArray(parsed?.items) ? parsed.items : [];
      const items: RemoteCartLineItem[] = list
        .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
        .map((entry) => {
          const skuId = String(entry.skuId ?? entry.id ?? '');
          const matchedDraft = draftItems.find((d) => d.externalSkuId === skuId);
          const qty = Number(entry.qty ?? entry.quantity ?? 0);
          const unitPrice = Number(entry.price ?? matchedDraft?.snapshotPrice ?? 0);
          const mrp = Number(entry.mrp ?? matchedDraft?.mrp ?? unitPrice);
          return {
            externalSkuId: skuId,
            name: String(entry.name ?? matchedDraft?.name ?? skuId),
            packSize: String(entry.packSize ?? matchedDraft?.packSize ?? '1 unit'),
            qty,
            requestedQty: matchedDraft?.qty ?? qty,
            unitPrice,
            mrp,
            lineTotal: unitPrice * qty,
            cappedByStock: false,
            note: entry.inStock === false ? 'Out of stock' : null,
            deepLinkUrl: config.instamartCheckoutUrl,
          };
        });
      const bill = computeBill(
        PROVIDER,
        items.map((i) => ({ qty: i.qty, sellingPrice: i.unitPrice, mrp: i.mrp })),
      );
      return {
        provider: PROVIDER,
        sourceType: 'live_mcp',
        items,
        bill,
        etaMinutes: PROVIDER_META[PROVIDER].baseEtaMinutes,
        verifiedAt: new Date().toISOString(),
        checkoutUrl: config.instamartCheckoutUrl,
        warnings: [],
      };
    });
  }

  async applyMutationsAndVerify(
    draftItems: DraftCartItem[],
    _diff: CartDiffEntry[],
  ): Promise<{ snapshot: RemoteCartSnapshot; hasConflict: boolean; summaryDetail: string }> {
    return withInstamartMcpClient(this.userId, async (client) => {
      const addr = await resolveInstamartAddress(this.userId, client);
      const updatePayload = draftItems.map((item) => ({
        skuId: item.externalSkuId,
        qty: item.qty,
      }));
      await client.callTool({
        name: 'update_cart',
        arguments: {
          addressId: addr.address.id,
          items: updatePayload,
        },
      });
      const fetched = await this.fetchRemoteCart(draftItems);
      const emptyBill = computeBill(PROVIDER, []);
      const snapshot: RemoteCartSnapshot = fetched ?? {
        provider: PROVIDER,
        sourceType: 'live_mcp',
        items: [],
        bill: emptyBill,
        etaMinutes: PROVIDER_META[PROVIDER].baseEtaMinutes,
        verifiedAt: new Date().toISOString(),
        checkoutUrl: config.instamartCheckoutUrl,
        warnings: [],
      };
      return {
        snapshot,
        hasConflict: false,
        summaryDetail: `Synced ${snapshot.items.length} item(s) to Swiggy Instamart cart.`,
      };
    });
  }
}

export async function getInstamartPaymentMethods(): Promise<ZeptoPaymentMethodsResponse> {
  return {
    orderTotal: null,
    totalItems: null,
    methods: [],
    unavailableNotes: ['Complete payment directly on Swiggy Instamart checkout.'],
    rawSummary: 'Instamart payment is completed on Swiggy Instamart checkout.',
  };
}

export async function placeInstamartOrder(
  _userId: string,
  params: { paymentMethod: ZeptoPaymentMethodId; userAddressId?: string },
): Promise<ZeptoOrderResult> {
  return {
    ok: false,
    paymentMethod: params.paymentMethod,
    orderId: null,
    paymentUrl: config.instamartCheckoutUrl,
    message: 'Complete payment directly on Swiggy Instamart checkout.',
  };
}

export async function checkInstamartPaymentStatus(
  orderId: string,
): Promise<ZeptoPaymentStatusResult> {
  return {
    orderId,
    status: 'unknown',
    paid: false,
    message: 'Check order status directly in Swiggy Instamart.',
  };
}

export async function closeInstamartSession(): Promise<void> {
  // Instamart uses short-lived per-request Streamable HTTP transports that close cleanly on exit.
}
