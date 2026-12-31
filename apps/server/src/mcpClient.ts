import { createHash, randomBytes } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  BUY_AGAIN_CATEGORY,
  CartDiffEntry,
  CATALOG_CATEGORIES,
  computeBill,
  computeDiscountPct,
  computeUnitPrice,
  DraftCartItem,
  ExternalSkuMeta,
  PROVIDER_META,
  ProductGroup,
  ProductOffer,
  ProviderConnection,
  ProviderId,
  RemoteCartLineItem,
  RemoteCartSnapshot,
  StockStatus,
  ZeptoOrderResult,
  ZeptoPaymentMethodId,
  ZeptoPaymentMethodOption,
  ZeptoPaymentMethodsResponse,
  ZeptoPaymentStatusResult,
} from '@quicksync/shared';
import { z } from 'zod';
import { config } from './config.js';
import { dbStore } from './db.js';
import { logAudit } from './policy.js';
import type { ProviderCartAdapter } from './syncEngine.js';
import { decryptSecret, encryptSecret, maskSecret, needsVaultReencrypt } from './vault.js';

const OAUTH_SESSION_TTL_MS = 10 * 60 * 1000;
const REFRESH_SKEW_MS = 5 * 60 * 1000;
const DISCOVERY_TIMEOUT_MS = 5_000;
const TOKEN_EXCHANGE_TIMEOUT_MS = 8_000;
const MCP_OP_TIMEOUT_MS = 8_000;

export class ReauthRequiredError extends Error {
  readonly code: string;
  readonly statusCode = 401 as const;
  readonly provider: ProviderId;

  constructor(provider: ProviderId, message: string) {
    super(message);
    this.name = 'ReauthRequiredError';
    this.provider = provider;
    this.code = `${provider.toUpperCase()}_REAUTH_REQUIRED`;
  }
}

const ProtectedResourceMetadataSchema = z.object({
  authorization_servers: z.array(z.string().url()).min(1),
  scopes_supported: z.array(z.string()).optional(),
  resource: z.string().url().optional(),
});

const OAuthMetadataSchema = z.object({
  issuer: z.string().url().optional(),
  authorization_endpoint: z.string().url(),
  token_endpoint: z.string().url(),
  registration_endpoint: z.string().url().optional(),
  revocation_endpoint: z.string().url().optional(),
  code_challenge_methods_supported: z.array(z.string()).optional(),
  scopes_supported: z.array(z.string()).optional(),
});
export type OAuthAuthorizationServerMetadata = z.infer<typeof OAuthMetadataSchema>;

/**
 * Least-privilege Zepto scopes: catalog, location, and cart management only.
 * Explicitly excludes `order:manage` and `checkout:manage` so checkout stays strictly HITL.
 */
const ZEPTO_LEAST_PRIVILEGE_SCOPES = [
  'tools:read',
  'dev.ucp.shopping.catalog.search:read',
  'dev.ucp.shopping.catalog.lookup:read',
  'dev.ucp.common.location.search:read',
  'dev.ucp.common.location.lookup:read',
  'dev.ucp.shopping.cart:manage',
  'tools:write',
];

const DynamicClientRegResponseSchema = z.object({
  client_id: z.string().min(1),
  client_secret: z.string().optional(),
});

async function registerDynamicOAuthClient(
  registrationEndpoint: string,
  redirectUri: string,
  providerName: string,
): Promise<{ ok: boolean; clientId?: string; error?: string }> {
  try {
    const res = await fetch(registrationEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        client_name: `ShopWithUs (${providerName})`,
        redirect_uris: [redirectUri],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      }),
      signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
    });
    const contentType = res.headers.get('content-type') ?? '';
    if (!res.ok || !contentType.toLowerCase().includes('json')) {
      return {
        ok: false,
        error: `Dynamic client registration returned HTTP ${res.status} from ${registrationEndpoint}.`,
      };
    }
    const parsed = DynamicClientRegResponseSchema.safeParse(await res.json());
    if (!parsed.success) {
      return { ok: false, error: 'Invalid dynamic client registration response.' };
    }
    return { ok: true, clientId: parsed.data.client_id };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Dynamic client registration failed.',
    };
  }
}

const TokenResponseSchema = z.object({
  access_token: z.string().min(1),
  token_type: z.string().default('Bearer'),
  expires_in: z.number().positive().optional(),
  refresh_token: z.string().min(1).optional(),
  scope: z.string().optional(),
});

// ---- RFC 7636 PKCE Helpers ----

export function generateCodeVerifier(byteLength = 32): string {
  return randomBytes(byteLength).toString('base64url');
}

export function generateCodeChallenge(verifier: string): string {
  return createHash('sha256').update(verifier, 'ascii').digest('base64url');
}

export function generateState(byteLength = 24): string {
  return randomBytes(byteLength).toString('base64url');
}

// ---- Provider Endpoint Helpers ----

export function getProviderMcpUrl(provider: ProviderId): string | null {
  switch (provider) {
    case 'zepto':
      return config.zeptoMcpUrl;
    case 'instamart':
      return config.instamartMcpUrl;
    case 'blinkit':
      return null;
  }
}

export function getProviderClientId(provider: ProviderId): string | undefined {
  switch (provider) {
    case 'zepto':
      return config.zeptoClientId;
    case 'instamart':
      return config.instamartClientId;
    case 'blinkit':
      return undefined;
  }
}

function getRedirectUri(provider: ProviderId): string {
  if (provider === 'zepto') {
    // Official Zepto MCP whitelisted loopback URIs: http://localhost/callback, http://127.0.0.1/callback, etc.
    return config.zeptoRedirectUri ?? 'http://localhost/callback';
  }
  if (provider === 'instamart') {
    return config.instamartRedirectUri ?? `${config.publicBaseUrl}/api/connections/instamart/auth/callback`;
  }
  return `${config.publicBaseUrl}/api/connections/${provider}/auth/callback`;
}

function getCheckoutUrl(provider: ProviderId): string {
  switch (provider) {
    case 'blinkit':
      return 'https://blinkit.com/';
    case 'zepto':
      return 'https://www.zeptonow.com/';
    case 'instamart':
      return config.instamartCheckoutUrl;
  }
}

// ---- Safe Timeout Helper ----

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${label} timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// ---- OAuth 2.1 Authorization Server Discovery ----

export interface DiscoveryResult {
  ok: boolean;
  metadataUrl: string;
  metadata?: OAuthAuthorizationServerMetadata;
  error?: string;
  statusCode?: number;
}

async function fetchAuthServerMetadata(
  authServerOrigin: string,
  timeoutMs: number,
): Promise<DiscoveryResult> {
  const metadataUrl = `${authServerOrigin.replace(/\/+$/, '')}/.well-known/oauth-authorization-server`;
  try {
    const res = await fetch(metadataUrl, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!res.ok) {
      return {
        ok: false,
        metadataUrl,
        statusCode: res.status,
        error: `Authorization server discovery returned HTTP ${res.status} from ${metadataUrl}.`,
      };
    }

    const contentType = res.headers.get('content-type') ?? '';
    if (!contentType.toLowerCase().includes('json')) {
      return {
        ok: false,
        metadataUrl,
        statusCode: res.status,
        error:
          'Remote server returned a non-JSON response (possible WAF or bot protection challenge — never bypassed).',
      };
    }

    const rawJson: unknown = await res.json();
    const parsed = OAuthMetadataSchema.safeParse(rawJson);
    if (!parsed.success) {
      return {
        ok: false,
        metadataUrl,
        error: `Invalid OAuth metadata schema from ${metadataUrl}.`,
      };
    }

    return { ok: true, metadataUrl, metadata: parsed.data, statusCode: res.status };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Discovery network error';
    return {
      ok: false,
      metadataUrl,
      error: `Failed to reach ${metadataUrl}: ${message}`,
    };
  }
}

/**
 * Two-step RFC 9728 Protected Resource Metadata discovery (`/.well-known/oauth-protected-resource`
 * -> `authorization_servers[0]` -> `/.well-known/oauth-authorization-server`), with direct
 * RFC 8414 fallback. Refuses to bypass WAF/CAPTCHA challenge pages or non-JSON responses.
 */
export async function discoverOAuthServer(
  mcpUrl: string,
  timeoutMs = DISCOVERY_TIMEOUT_MS,
): Promise<DiscoveryResult> {
  const origin = new URL(mcpUrl).origin;
  const protectedResourceUrl = `${origin}/.well-known/oauth-protected-resource`;

  // Step 1: Try RFC 9728 Protected Resource Metadata (used by Zepto MCP)
  try {
    const prRes = await fetch(protectedResourceUrl, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const prContentType = prRes.headers.get('content-type') ?? '';
    if (prRes.ok && prContentType.toLowerCase().includes('json')) {
      const prParsed = ProtectedResourceMetadataSchema.safeParse(await prRes.json());
      if (prParsed.success) {
        const authServerUrl = prParsed.data.authorization_servers[0];
        const discovered = await fetchAuthServerMetadata(authServerUrl, timeoutMs);
        if (discovered.ok) {
          return discovered;
        }
      }
    }
  } catch {
    // Fall through to direct RFC 8414 discovery
  }

  // Step 2: Direct RFC 8414 fallback
  return fetchAuthServerMetadata(origin, timeoutMs);
}

// ---- Indian Mobile Normalization & Masking ----

/**
 * Normalizes an Indian mobile number (with optional +91 / 91 / 0 prefix, spaces, or dashes)
 * into a 10-digit string starting with 6-9, or returns null if invalid.
 */
export function normalizeIndianMobile(input: string): string | null {
  const digits = input.replace(/\D/g, '');
  let ten = digits;
  if (digits.length === 12 && digits.startsWith('91')) {
    ten = digits.slice(2);
  } else if (digits.length === 11 && digits.startsWith('0')) {
    ten = digits.slice(1);
  }
  if (!/^[6-9]\d{9}$/.test(ten)) {
    return null;
  }
  return ten;
}

export function maskIndianMobile(tenDigits: string): string {
  const safe = tenDigits.slice(-4);
  return `+91 ••••••${safe}`;
}

// ---- OAuth 2.1 Start & Callback Flow ----

export interface OAuthStartResult {
  mode: 'ready' | 'setup_required' | 'unsupported' | 'discovery_unavailable';
  provider: ProviderId;
  mcpEndpoint: string | null;
  redirectUri: string | null;
  authorizationUrl: string | null;
  state: string | null;
  expiresAt: string | null;
  mobileMasked?: string | null;
  instructions: string[];
  error?: string;
}

export function sanitizeReturnToPath(raw?: string | null): string {
  const trimmed = raw?.trim();
  if (!trimmed) return '/?tab=shop';
  // Allow only relative app paths (`/?...` or `/...`), never protocol-relative `//` or external URLs.
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return trimmed;
  }
  return '/?tab=shop';
}

export async function createOAuthStartSession(
  userId: string,
  provider: ProviderId,
  options?: { mobileNumber?: string; returnTo?: string | null },
): Promise<OAuthStartResult> {
  const mcpEndpoint = getProviderMcpUrl(provider);
  const meta = PROVIDER_META[provider];
  const normalizedMobile = options?.mobileNumber
    ? normalizeIndianMobile(options.mobileNumber)
    : null;
  const mobileMasked = normalizedMobile ? maskIndianMobile(normalizedMobile) : null;

  if (provider === 'blinkit' || !mcpEndpoint) {
    await logAudit(userId, {
      provider,
      action: `${provider}.oauth.unsupported`,
      policyDecision: 'info',
      summary: 'Blinkit does not offer an official OAuth MCP endpoint; use deep-link handoff or optional read-only API key.',
    });
    return {
      mode: 'unsupported',
      provider,
      mcpEndpoint: null,
      redirectUri: null,
      authorizationUrl: null,
      state: null,
      expiresAt: null,
      instructions: [
        'Blinkit does not publish an official MCP cart-write API.',
        'ShopWithUs never scrapes closed APIs or bypasses CAPTCHAs/WAFs.',
        'Use the verified deep-link handoff checklist or configure an authorized read-only API key in Settings.',
      ],
    };
  }

  const redirectUri = getRedirectUri(provider);
  let clientId = getProviderClientId(provider);
  const envVarName = 'ZEPTO_CLIENT_ID';

  const discovery = await discoverOAuthServer(mcpEndpoint);
  if (!discovery.ok || !discovery.metadata) {
    await logAudit(userId, {
      provider,
      action: `${provider}.oauth.discovery_failed`,
      policyDecision: 'info',
      summary: `${meta.name} OAuth discovery unavailable: ${discovery.error ?? 'unknown error'}`,
      details: { metadataUrl: discovery.metadataUrl, statusCode: discovery.statusCode ?? null },
    });

    const zeptoNote = [
      `Could not discover Zepto OAuth metadata from ${discovery.metadataUrl}.`,
      'Zepto uses RFC 9728 metadata (https://mcp.zepto.co.in/.well-known/oauth-protected-resource -> https://auth.zepto.co.in).',
      'Ensure ZEPTO_REDIRECT_URI is one of the official allowlisted URIs (e.g. http://localhost/callback) — see https://github.com/zeptonow/mcp.',
    ];

    return {
      mode: !clientId ? 'setup_required' : 'discovery_unavailable',
      provider,
      mcpEndpoint,
      redirectUri,
      authorizationUrl: null,
      state: null,
      expiresAt: null,
      error: discovery.error,
      instructions: zeptoNote,
    };
  }

  // If no static client_id is configured, attempt RFC 7591 Dynamic Client Registration
  let registeredDynamically = false;
  let dcrError: string | undefined;
  if (!clientId && discovery.metadata.registration_endpoint) {
    const reg = await registerDynamicOAuthClient(
      discovery.metadata.registration_endpoint,
      redirectUri,
      meta.name,
    );
    if (reg.ok && reg.clientId) {
      clientId = reg.clientId;
      registeredDynamically = true;
      await logAudit(userId, {
        provider,
        action: `${provider}.oauth.dcr_registered`,
        policyDecision: 'info',
        summary: `Registered dynamic OAuth 2.1 client with ${meta.name} (RFC 7591).`,
        details: { registrationEndpoint: discovery.metadata.registration_endpoint, redirectUri },
      });
    } else {
      dcrError = reg.error;
      await logAudit(userId, {
        provider,
        action: `${provider}.oauth.dcr_failed`,
        policyDecision: 'info',
        summary: `${meta.name} dynamic client registration failed: ${reg.error ?? 'unknown error'}`,
      });
    }
  }

  if (!clientId) {
    await logAudit(userId, {
      provider,
      action: `${provider}.oauth.setup_required`,
      policyDecision: 'info',
      summary: `${meta.name} OAuth start requested without ${envVarName} configured; returned setup instructions.`,
      details: { mcpEndpoint, redirectUri, dcrError: dcrError ?? null },
    });
    return {
      mode: 'setup_required',
      provider,
      mcpEndpoint,
      redirectUri,
      authorizationUrl: null,
      state: null,
      expiresAt: null,
      ...(dcrError ? { error: dcrError } : {}),
      instructions: [
        ...(dcrError ? [`Dynamic client registration failed: ${dcrError}`] : []),
        `Ensure redirect URI (${redirectUri}) is whitelisted with ${meta.name} MCP (${mcpEndpoint}), or register a static OAuth 2.1 PKCE client.`,
        `If using a static client, set ${envVarName}=<your_client_id> in your server environment (.env) and restart the server.`,
        'Re-trigger Sign In to begin the PKCE authorization flow.',
      ],
    };
  }

  const verifier = generateCodeVerifier();
  const challenge = generateCodeChallenge(verifier);
  const state = generateState();
  const expiresAt = new Date(Date.now() + OAUTH_SESSION_TTL_MS).toISOString();
  const safeReturnTo = sanitizeReturnToPath(options?.returnTo);

  await dbStore.saveOAuthSession(userId, {
    state,
    provider,
    // Store verifier + resolved clientId (+ optional mobile number) encrypted with userId-bound AAD.
    codeVerifierEncrypted: encryptSecret(
      JSON.stringify({
        verifier,
        clientId,
        ...(normalizedMobile ? { mobileNumber: normalizedMobile } : {}),
      }),
      `${userId}:${provider}:pkce`,
    ),
    redirectUri,
    authorizationEndpoint: discovery.metadata.authorization_endpoint,
    tokenEndpoint: discovery.metadata.token_endpoint,
    returnTo: safeReturnTo,
    expiresAt,
  });

  const authUrl = new URL(discovery.metadata.authorization_endpoint);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('client_id', clientId);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('code_challenge', challenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  authUrl.searchParams.set('state', state);
  if (normalizedMobile) {
    authUrl.searchParams.set('login_hint', `+91${normalizedMobile}`);
  }
  const supported = discovery.metadata.scopes_supported ?? [];
  const defaultScopes =
    provider === 'zepto'
      ? ZEPTO_LEAST_PRIVILEGE_SCOPES.filter(
          (scope) => supported.length === 0 || supported.includes(scope),
        ).join(' ')
      : supported.length
        ? supported.slice(0, 6).join(' ')
        : 'mcp:tools mcp:resources mcp:prompts';
  authUrl.searchParams.set('scope', defaultScopes);

  await logAudit(userId, {
    provider,
    action: `${provider}.oauth.started`,
    policyDecision: 'info',
    summary: `Created PKCE OAuth 2.1 authorization session for ${meta.name}${mobileMasked ? ` (${mobileMasked})` : ''} (${registeredDynamically ? 'RFC 7591 dynamic client' : 'static client_id'}, expires in 10 min).`,
    details: { mcpEndpoint, redirectUri, expiresAt, registeredDynamically, mobileMasked },
  });

  return {
    mode: 'ready',
    provider,
    mcpEndpoint,
    redirectUri,
    authorizationUrl: authUrl.toString(),
    state,
    expiresAt,
    mobileMasked,
    instructions: [
      `Redirecting to ${meta.name} OAuth 2.1 login screen.`,
      `Sign in with your Indian mobile number & OTP. Callback redirects to ${redirectUri}.`,
    ],
  };
}

/**
 * Best-effort RFC 7009 remote token revocation (used by Zepto via `revocation_endpoint`).
 * Never throws so local credential wiping always completes safely.
 */
export async function revokeProviderTokenRemote(
  userId: string,
  provider: ProviderId,
): Promise<{
  attempted: boolean;
  revoked: boolean;
  detail: string;
}> {
  const mcpEndpoint = getProviderMcpUrl(provider);
  if (!mcpEndpoint) {
    return { attempted: false, revoked: false, detail: 'No MCP endpoint configured.' };
  }
  const tokenResult = await readStoredAccessTokenForRevoke(userId, provider);
  if (!tokenResult) {
    return { attempted: false, revoked: false, detail: 'No stored access token to revoke.' };
  }

  try {
    const discovery = await discoverOAuthServer(mcpEndpoint);
    const revocationEndpoint = discovery.metadata?.revocation_endpoint;
    if (!discovery.ok || !revocationEndpoint) {
      return {
        attempted: false,
        revoked: false,
        detail: 'Provider does not advertise a revocation_endpoint.',
      };
    }

    const body = new URLSearchParams({ token: tokenResult.token });
    const clientId = tokenResult.clientId ?? getProviderClientId(provider);
    if (clientId) body.set('client_id', clientId);

    const res = await fetch(revocationEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: body.toString(),
      signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
    });

    return {
      attempted: true,
      revoked: res.ok,
      detail: res.ok
        ? `Remote token revoked via ${revocationEndpoint} (HTTP ${res.status}).`
        : `Remote revocation returned HTTP ${res.status}.`,
    };
  } catch (err) {
    return {
      attempted: true,
      revoked: false,
      detail: err instanceof Error ? err.message : 'Remote revocation failed.',
    };
  }
}

export interface OAuthCallbackResult {
  ok: boolean;
  statusCode: 200 | 400 | 401 | 502;
  connection?: ProviderConnection;
  tokenType?: string;
  scope?: string | null;
  expiresAt?: string | null;
  returnTo?: string | null;
  error?: string;
}

export async function handleOAuthCallback(
  userId: string,
  provider: ProviderId,
  code: string,
  state: string,
  options?: { mobileNumber?: string },
): Promise<OAuthCallbackResult> {
  if (provider === 'blinkit') {
    return {
      ok: false,
      statusCode: 400,
      error: 'Blinkit does not support OAuth MCP callback flows.',
    };
  }

  const session = await dbStore.consumeOAuthSession(userId, state);
  if (!session || session.provider !== provider) {
    await logAudit(userId, {
      provider,
      action: `${provider}.oauth.callback_invalid_state`,
      policyDecision: 'denied',
      summary: `Rejected ${PROVIDER_META[provider].name} OAuth callback due to missing, expired, or mismatched PKCE state.`,
    });
    return {
      ok: false,
      statusCode: 400,
      error: 'Invalid or expired OAuth state parameter. Please restart the connection flow.',
    };
  }

  if (!session.tokenEndpoint) {
    return {
      ok: false,
      statusCode: 400,
      error: 'OAuth token endpoint is missing for this session.',
    };
  }

  let codeVerifier: string;
  let clientId: string | undefined = getProviderClientId(provider);
  let sessionMobile: string | null = options?.mobileNumber
    ? normalizeIndianMobile(options.mobileNumber)
    : null;
  try {
    const rawSecret = decryptSecret(session.codeVerifierEncrypted, `${userId}:${provider}:pkce`);
    if (rawSecret.startsWith('{')) {
      const parsedPayload = JSON.parse(rawSecret) as {
        verifier?: string;
        clientId?: string;
        mobileNumber?: string;
      };
      codeVerifier = parsedPayload.verifier ?? rawSecret;
      if (parsedPayload.clientId) clientId = parsedPayload.clientId;
      if (parsedPayload.mobileNumber) {
        sessionMobile = normalizeIndianMobile(parsedPayload.mobileNumber) ?? sessionMobile;
      }
    } else {
      codeVerifier = rawSecret;
    }
  } catch {
    return {
      ok: false,
      statusCode: 400,
      error: 'Stored PKCE verifier could not be decrypted. Check QUICKSYNC_VAULT_KEY and retry.',
    };
  }

  if (!clientId) {
    return {
      ok: false,
      statusCode: 400,
      error: 'OAuth client_id is missing for this session. Restart the connection flow.',
    };
  }

  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: session.redirectUri,
    client_id: clientId,
    code_verifier: codeVerifier,
  });

  try {
    const tokenRes = await fetch(session.tokenEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: body.toString(),
      signal: AbortSignal.timeout(TOKEN_EXCHANGE_TIMEOUT_MS),
    });

    const contentType = tokenRes.headers.get('content-type') ?? '';
    if (!tokenRes.ok || !contentType.toLowerCase().includes('json')) {
      await logAudit(userId, {
        provider,
        action: `${provider}.oauth.token_exchange_failed`,
        policyDecision: 'denied',
        summary: `${PROVIDER_META[provider].name} token exchange failed (HTTP ${tokenRes.status}).`,
      });
      return {
        ok: false,
        statusCode: tokenRes.status === 401 ? 401 : 502,
        error: `OAuth token exchange failed with HTTP ${tokenRes.status}.`,
      };
    }

    const rawToken: unknown = await tokenRes.json();
    const parsed = TokenResponseSchema.safeParse(rawToken);
    if (!parsed.success) {
      return {
        ok: false,
        statusCode: 502,
        error: 'OAuth provider returned an unexpected token response format.',
      };
    }

    const expiresAt = parsed.data.expires_in
      ? new Date(Date.now() + parsed.data.expires_in * 1000).toISOString()
      : null;

    const masked = maskSecret(parsed.data.access_token);
    const mobileMasked = sessionMobile ? maskIndianMobile(sessionMobile) : null;
    const accountLabel = mobileMasked ?? `OAuth connected (${masked})`;

    const encrypted = encryptSecret(
      JSON.stringify({
        type: 'oauth2',
        accessToken: parsed.data.access_token,
        refreshToken: parsed.data.refresh_token ?? null,
        clientId,
        tokenEndpoint: session.tokenEndpoint,
        tokenType: parsed.data.token_type,
        scope: parsed.data.scope ?? null,
        mobileMasked,
        obtainedAt: new Date().toISOString(),
      }),
      `${userId}:${provider}`,
    );

    const connection = await dbStore.storeProviderEncryptedCredentials(
      userId,
      provider,
      encrypted,
      accountLabel,
      expiresAt,
    );

    await logAudit(userId, {
      provider,
      action: `${provider}.oauth.connected`,
      policyDecision: 'info',
      summary: `Connected ${connection.meta.name} via OAuth 2.1 PKCE${mobileMasked ? ` (${mobileMasked})` : ''} (access token encrypted with AES-256-GCM).`,
      details: { maskedToken: masked, mobileMasked, scope: parsed.data.scope ?? null, expiresAt },
    });

    return {
      ok: true,
      statusCode: 200,
      connection,
      tokenType: parsed.data.token_type,
      scope: parsed.data.scope ?? null,
      expiresAt,
      returnTo: session.returnTo ?? null,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Token exchange network error';
    await logAudit(userId, {
      provider,
      action: `${provider}.oauth.token_exchange_error`,
      policyDecision: 'denied',
      summary: `${PROVIDER_META[provider].name} token exchange error: ${message}`,
    });
    return {
      ok: false,
      statusCode: 502,
      error: `Failed to exchange authorization code: ${message}`,
    };
  }
}

// ---- Stored Token Loader & Automatic Refresh Rotation (Server-side only) ----

interface StoredCredentialPayload {
  type?: string;
  accessToken?: string;
  refreshToken?: string | null;
  clientId?: string | null;
  tokenEndpoint?: string | null;
  tokenType?: string;
  scope?: string | null;
  mobileMasked?: string | null;
  obtainedAt?: string;
  key?: string;
}

export type TokenResolution =
  | { ok: true; token: string; refreshed: boolean }
  | { ok: false; reason: string; reauthRequired: boolean };

const refreshLocks = new Map<string, Promise<TokenResolution>>();

function sessionKey(userId: string, provider: ProviderId): string {
  return `${userId}:${provider}`;
}

function decodeStoredCredential(
  userId: string,
  provider: ProviderId,
  encryptedCredentials: string,
): StoredCredentialPayload | null {
  const aad = sessionKey(userId, provider);
  try {
    return JSON.parse(decryptSecret(encryptedCredentials, aad)) as StoredCredentialPayload;
  } catch {
    if (encryptedCredentials.startsWith('v1:')) {
      try {
        return JSON.parse(decryptSecret(encryptedCredentials)) as StoredCredentialPayload;
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function readStoredAccessTokenForRevoke(
  userId: string,
  provider: ProviderId,
): Promise<{ token: string; clientId: string | null } | null> {
  const raw = await dbStore.getRawEncryptedCredentials(userId, provider);
  if (!raw || !raw.encryptedCredentials) return null;
  const decoded = decodeStoredCredential(userId, provider, raw.encryptedCredentials);
  if (!decoded) return null;
  const token =
    decoded.type === 'oauth2'
      ? decoded.accessToken
      : decoded.type === 'api_key'
        ? decoded.key
        : undefined;
  if (!token) return null;
  return { token, clientId: decoded.clientId ?? null };
}

/**
 * Returns non-secret token capability metadata safe to expose to the UI.
 */
export async function getConnectionTokenMeta(
  userId: string,
  provider: ProviderId,
): Promise<{ hasRefreshToken: boolean }> {
  const raw = await dbStore.getRawEncryptedCredentials(userId, provider);
  if (!raw || raw.status !== 'connected' || !raw.encryptedCredentials) {
    return { hasRefreshToken: false };
  }
  const decoded = decodeStoredCredential(userId, provider, raw.encryptedCredentials);
  return {
    hasRefreshToken: Boolean(decoded?.type === 'oauth2' && decoded.refreshToken),
  };
}

async function performOAuthRefresh(
  userId: string,
  provider: ProviderId,
  fetchImpl: typeof fetch,
): Promise<TokenResolution> {
  const meta = PROVIDER_META[provider];
  const raw = await dbStore.getRawEncryptedCredentials(userId, provider);
  if (!raw || raw.status !== 'connected' || !raw.encryptedCredentials) {
    return {
      ok: false,
      reauthRequired: true,
      reason: `${meta.name} session expired. Please sign in again with OTP.`,
    };
  }

  const decoded = decodeStoredCredential(userId, provider, raw.encryptedCredentials);
  if (!decoded) {
    return {
      ok: false,
      reauthRequired: true,
      reason: `Unable to decrypt stored credentials for ${meta.name}. Please sign in again.`,
    };
  }

  const refreshToken = decoded.type === 'oauth2' ? decoded.refreshToken : null;
  if (!refreshToken) {
    await dbStore.markProviderExpired(userId, provider);
    await closeMcpSession(userId, provider).catch(() => {});
    await logAudit(userId, {
      provider,
      action: `${provider}.oauth.session_expired`,
      policyDecision: 'denied',
      summary: `${meta.name} access token expired and no refresh token is stored; marked session expired.`,
    });
    return {
      ok: false,
      reauthRequired: true,
      reason: `${meta.name} session expired. Please sign in again with OTP.`,
    };
  }

  let tokenEndpoint = decoded.tokenEndpoint ?? null;
  if (!tokenEndpoint) {
    const mcpEndpoint = getProviderMcpUrl(provider);
    if (mcpEndpoint) {
      const discovery = await discoverOAuthServer(mcpEndpoint);
      if (discovery.ok && discovery.metadata?.token_endpoint) {
        tokenEndpoint = discovery.metadata.token_endpoint;
      }
    }
  }
  if (!tokenEndpoint) {
    return {
      ok: false,
      reauthRequired: false,
      reason: `Could not resolve ${meta.name} OAuth token endpoint to refresh session.`,
    };
  }

  const clientId = decoded.clientId ?? getProviderClientId(provider) ?? null;
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  });
  if (clientId) {
    body.set('client_id', clientId);
  }

  try {
    const tokenRes = await fetchImpl(tokenEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: body.toString(),
      signal: AbortSignal.timeout(TOKEN_EXCHANGE_TIMEOUT_MS),
    });

    const contentType = tokenRes.headers.get('content-type') ?? '';
    if (!tokenRes.ok) {
      let oauthErrorCode: string | null = null;
      if (contentType.toLowerCase().includes('json')) {
        const errPayload = (await tokenRes.json().catch(() => null)) as { error?: string } | null;
        oauthErrorCode = typeof errPayload?.error === 'string' ? errPayload.error : null;
      }

      const terminal =
        tokenRes.status === 400 ||
        tokenRes.status === 401 ||
        oauthErrorCode === 'invalid_grant' ||
        oauthErrorCode === 'invalid_client' ||
        oauthErrorCode === 'unauthorized_client';

      if (terminal) {
        await dbStore.markProviderExpired(userId, provider);
        await closeMcpSession(userId, provider).catch(() => {});
        await logAudit(userId, {
          provider,
          action: `${provider}.oauth.refresh_rejected`,
          policyDecision: 'denied',
          summary: `${meta.name} refresh token rejected (HTTP ${tokenRes.status}${oauthErrorCode ? `, ${oauthErrorCode}` : ''}); marked session expired.`,
        });
        return {
          ok: false,
          reauthRequired: true,
          reason: `${meta.name} session expired. Please sign in again with OTP.`,
        };
      }

      return {
        ok: false,
        reauthRequired: false,
        reason: `${meta.name} token refresh temporarily failed (HTTP ${tokenRes.status}).`,
      };
    }

    if (!contentType.toLowerCase().includes('json')) {
      return {
        ok: false,
        reauthRequired: false,
        reason: `${meta.name} token refresh returned a non-JSON response.`,
      };
    }

    const parsed = TokenResponseSchema.safeParse(await tokenRes.json());
    if (!parsed.success) {
      return {
        ok: false,
        reauthRequired: false,
        reason: `${meta.name} returned an unexpected token refresh payload.`,
      };
    }

    const nextExpiresAt = parsed.data.expires_in
      ? new Date(Date.now() + parsed.data.expires_in * 1000).toISOString()
      : null;
    const nextRefreshToken = parsed.data.refresh_token ?? refreshToken;
    const existingConn = await dbStore.getProviderConnection(userId, provider);
    const nextAccountLabel =
      existingConn.accountLabel && existingConn.accountLabel !== 'Disconnected'
        ? existingConn.accountLabel
        : decoded.mobileMasked ?? `OAuth connected (${maskSecret(parsed.data.access_token)})`;

    const encrypted = encryptSecret(
      JSON.stringify({
        type: 'oauth2',
        accessToken: parsed.data.access_token,
        refreshToken: nextRefreshToken,
        clientId,
        tokenEndpoint,
        tokenType: parsed.data.token_type,
        scope: parsed.data.scope ?? decoded.scope ?? null,
        mobileMasked: decoded.mobileMasked ?? null,
        obtainedAt: new Date().toISOString(),
      }),
      sessionKey(userId, provider),
    );

    await dbStore.storeProviderEncryptedCredentials(
      userId,
      provider,
      encrypted,
      nextAccountLabel,
      nextExpiresAt,
    );
    await logAudit(userId, {
      provider,
      action: `${provider}.oauth.token_refreshed`,
      policyDecision: 'info',
      summary: `Silently refreshed ${meta.name} OAuth access token${parsed.data.refresh_token ? ' (rotated refresh_token)' : ''}.`,
      details: { expiresAt: nextExpiresAt, rotatedRefreshToken: Boolean(parsed.data.refresh_token) },
    });

    return { ok: true, token: parsed.data.access_token, refreshed: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Network error';
    return {
      ok: false,
      reauthRequired: false,
      reason: `Could not reach ${meta.name} to refresh token: ${message}`,
    };
  }
}

/**
 * Loads a valid bearer token, transparently refreshing via distributed single-flight
 * `refresh_token` rotation when nearing expiry, already expired, or forced after 401.
 */
export async function ensureFreshBearerToken(
  userId: string,
  provider: ProviderId,
  options?: { force?: boolean; skewMs?: number; fetchImpl?: typeof fetch },
): Promise<TokenResolution> {
  const meta = PROVIDER_META[provider];
  const raw = await dbStore.getRawEncryptedCredentials(userId, provider);
  if (!raw || raw.status !== 'connected' || !raw.encryptedCredentials) {
    return {
      ok: false,
      reauthRequired: raw?.status === 'expired',
      reason:
        raw?.status === 'expired'
          ? `${meta.name} session expired. Please sign in again with OTP.`
          : `${meta.name} is not connected with live credentials.`,
    };
  }

  const decoded = decodeStoredCredential(userId, provider, raw.encryptedCredentials);
  if (!decoded) {
    return {
      ok: false,
      reauthRequired: true,
      reason: `Unable to decrypt stored credentials for ${meta.name}.`,
    };
  }

  if (decoded.type === 'api_key') {
    if (!decoded.key) {
      return { ok: false, reauthRequired: true, reason: `Stored API key for ${meta.name} is empty.` };
    }
    return { ok: true, token: decoded.key, refreshed: false };
  }

  const currentToken = decoded.type === 'oauth2' ? decoded.accessToken : undefined;
  const skewMs = options?.skewMs ?? REFRESH_SKEW_MS;
  const expiresAtMs = raw.expiresAt ? Date.parse(raw.expiresAt) : null;
  const isExpired = expiresAtMs !== null && Number.isFinite(expiresAtMs) && expiresAtMs <= Date.now();
  const needsProactiveRefresh =
    expiresAtMs !== null && Number.isFinite(expiresAtMs) && expiresAtMs - Date.now() <= skewMs;

  const shouldRefresh = Boolean(options?.force) || isExpired || (needsProactiveRefresh && Boolean(decoded.refreshToken));

  if (!shouldRefresh && currentToken) {
    if (needsVaultReencrypt(raw.encryptedCredentials)) {
      const upgraded = encryptSecret(JSON.stringify(decoded), sessionKey(userId, provider));
      const conn = await dbStore.getProviderConnection(userId, provider);
      await dbStore.storeProviderEncryptedCredentials(
        userId,
        provider,
        upgraded,
        conn.accountLabel ?? 'OAuth connected',
        raw.expiresAt,
      );
    }
    return { ok: true, token: currentToken, refreshed: false };
  }

  const lockKey = sessionKey(userId, provider);
  const inflight = refreshLocks.get(lockKey);
  if (inflight) {
    return inflight;
  }

  const fetchImpl = options?.fetchImpl ?? fetch;
  const refreshPromise = (async (): Promise<TokenResolution> => {
    const lockHandle = await dbStore.acquireRefreshLock(userId, provider, 15_000);
    if (!lockHandle) {
      // Another replica is refreshing this user's token; wait briefly and read updated token.
      for (let i = 0; i < 6; i += 1) {
        await sleep(300);
        const latest = await dbStore.getRawEncryptedCredentials(userId, provider);
        if (latest && latest.status === 'connected' && latest.encryptedCredentials) {
          const latestExp = latest.expiresAt ? Date.parse(latest.expiresAt) : null;
          if (!latestExp || latestExp - Date.now() > skewMs) {
            const latestDecoded = decodeStoredCredential(userId, provider, latest.encryptedCredentials);
            if (latestDecoded?.type === 'oauth2' && latestDecoded.accessToken) {
              return { ok: true, token: latestDecoded.accessToken, refreshed: true };
            }
          }
        }
      }
      if (!isExpired && !options?.force && currentToken) {
        return { ok: true, token: currentToken, refreshed: false };
      }
      return {
        ok: false,
        reauthRequired: false,
        reason: `${meta.name} token refresh in progress on another worker; please retry.`,
      };
    }

    try {
      return await performOAuthRefresh(userId, provider, fetchImpl);
    } finally {
      await dbStore.releaseRefreshLock(userId, provider, lockHandle).catch(() => {});
    }
  })().finally(() => {
    refreshLocks.delete(lockKey);
  });

  refreshLocks.set(lockKey, refreshPromise);
  const refreshed = await refreshPromise;

  if (!refreshed.ok && !refreshed.reauthRequired && !isExpired && !options?.force && currentToken) {
    return { ok: true, token: currentToken, refreshed: false };
  }
  return refreshed;
}

// ---- Real MCP Provider Session Manager & Zepto Live Helpers ----

type DiscoveredTool = {
  name: string;
  description?: string;
};

interface ZeptoSavedAddressEntry {
  id: string;
  label: string | null;
  postalCode: string | null;
}

export interface ZeptoLocationSyncResult {
  status: 'matched' | 'store_selected' | 'mismatch' | 'no_local_location' | 'not_connected' | 'error';
  userPincode: string | null;
  zeptoSavedPostalCode: string | null;
  zeptoAddressLabel: string | null;
  pincodeMismatch: boolean;
  message: string;
}

interface ActiveMcpSession {
  userId: string;
  provider: ProviderId;
  client: Client;
  transport: StreamableHTTPClientTransport;
  tools: DiscoveredTool[];
  savedAddresses: ZeptoSavedAddressEntry[];
  addressId: string | null;
  addressLabel: string | null;
  postalCode: string | null;
  zeptoSavedPostalCode: string | null;
  pincodeMismatch: boolean;
  pincodeMessage: string | null;
  pastOrderPrimed: boolean;
  pastOrderGroups: ProductGroup[];
  pastOrderNames: string[];
  lastUsedAt: number;
}

const SESSION_IDLE_MS = 15 * 60 * 1000;
const LIVE_OFFER_CACHE_TTL_MS = 15 * 60 * 1000;
const LIVE_CATALOG_CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_CATALOG_PAGE = 5;
const INITIAL_ALL_BATCH_DELAY_MS = 450;

/**
 * Representative query per category for the initial "All" catalog load.
 * Splits cleanly into 2 gentle `search_multiple_products` calls (7 queries each)
 * instead of flooding Zepto with ~78 individual `search_products` calls.
 */
const ZEPTO_ALL_CATEGORY_SEED: Array<{ cat: (typeof CATALOG_CATEGORIES)[number]; query: string }> = [
  { cat: 'Fruits & Vegetables', query: 'tomato' },
  { cat: 'Dairy, Bread & Eggs', query: 'milk' },
  { cat: 'Atta, Rice, Oil & Dals', query: 'atta' },
  { cat: 'Masala & Dry Fruits', query: 'garam masala' },
  { cat: 'Breakfast & Instant Food', query: 'maggi' },
  { cat: 'Snacks & Munchies', query: 'chips' },
  { cat: 'Cold Drinks & Juices', query: 'coca cola' },
  { cat: 'Tea, Coffee & Health', query: 'tata tea' },
  { cat: 'Bakery & Sweet Tooth', query: 'chocolate' },
  { cat: 'Sauces & Spreads', query: 'ketchup' },
  { cat: 'Cleaning & Household', query: 'detergent' },
  { cat: 'Personal Care & Bath', query: 'shampoo' },
  { cat: 'Baby Care', query: 'diapers' },
  { cat: 'Frozen & Non-Veg', query: 'frozen peas' },
];

const MAX_ACTIVE_SESSIONS = 200;
const activeSessions = new Map<string, ActiveMcpSession>();
const sessionConnectLocks = new Map<string, Promise<ActiveMcpSession>>();
const liveOfferCache = new Map<string, { offer: ProductOffer; cachedAt: number }>();
const liveCatalogCache = new Map<
  string,
  {
    groups: ProductGroup[];
    categories: string[];
    page: number;
    hasMore: boolean;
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

export const ZEPTO_CATEGORY_QUERIES: Record<string, string[]> = {
  'fruits & vegetables': ['tomato', 'onion', 'potato', 'banana', 'apple', 'coriander', 'carrot', 'cucumber'],
  'dairy, bread & eggs': ['milk', 'paneer', 'curd', 'butter', 'bread', 'eggs', 'cheese', 'ghee'],
  'atta, rice, oil & dals': ['atta', 'basmati rice', 'toor dal', 'sunflower oil', 'sugar', 'salt', 'moong dal', 'besan'],
  'masala & dry fruits': ['turmeric powder', 'garam masala', 'jeera', 'almonds', 'cashews', 'raisins', 'chilli powder', 'makhana'],
  'breakfast & instant food': ['oats', 'cornflakes', 'maggi', 'pasta', 'peanut butter', 'jam', 'muesli', 'dosa batter'],
  'snacks & munchies': ['chips', 'namkeen', 'biscuits', 'popcorn', 'makhana', 'kurkure', 'bhujia', 'cookies'],
  'cold drinks & juices': ['coca cola', 'sprite', 'orange juice', 'coconut water', 'soda', 'lassi', 'mango drink', 'energy drink'],
  'tea, coffee & health': ['tata tea', 'coffee', 'green tea', 'bournvita', 'protein', 'horlicks', 'nescafe', 'red label'],
  'bakery & sweet tooth': ['chocolate', 'cake', 'cookies', 'ice cream', 'rusk', 'gulab jamun', 'brownie', 'dairy milk'],
  'sauces & spreads': ['ketchup', 'mayonnaise', 'soy sauce', 'pickle', 'cheese spread', 'nutella', 'schezwan', 'hummus'],
  'cleaning & household': ['detergent', 'dishwash', 'floor cleaner', 'garbage bag', 'tissue', 'toilet cleaner', 'foil', 'antiseptic'],
  'personal care & bath': ['bath soap', 'shampoo', 'toothpaste', 'face wash', 'handwash', 'body lotion', 'deodorant', 'hair oil'],
  'baby care': ['diapers', 'baby wipes', 'baby soap', 'baby lotion', 'baby wash', 'cerelac', 'baby oil', 'baby powder'],
  'frozen & non-veg': ['frozen peas', 'chicken', 'fish', 'nuggets', 'sweet corn', 'french fries', 'momos', 'parotta'],
};

function cacheLiveOffer(userId: string, offer: ProductOffer): void {
  liveOfferCache.set(`${userId}:${offer.provider}:${offer.externalSkuId}`, {
    offer,
    cachedAt: Date.now(),
  });
}

export function getCachedLiveOffer(
  userId: string,
  provider: ProviderId,
  externalSkuId: string,
): ProductOffer | null {
  const key = `${userId}:${provider}:${externalSkuId}`;
  const entry = liveOfferCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.cachedAt > LIVE_OFFER_CACHE_TTL_MS) {
    liveOfferCache.delete(key);
    return null;
  }
  return entry.offer;
}

export async function closeMcpSession(userId: string, provider: ProviderId): Promise<void> {
  const key = sessionKey(userId, provider);
  const existing = activeSessions.get(key);
  activeSessions.delete(key);
  sessionConnectLocks.delete(key);
  for (const cacheKey of Array.from(liveCatalogCache.keys())) {
    if (cacheKey.startsWith(`${key}:`)) liveCatalogCache.delete(cacheKey);
  }
  for (const offerKey of Array.from(liveOfferCache.keys())) {
    if (offerKey.startsWith(`${key}:`)) liveOfferCache.delete(offerKey);
  }
  if (existing) {
    await existing.client.close().catch(() => {});
    await existing.transport.close().catch(() => {});
  }
}

export async function closeAllMcpSessions(): Promise<void> {
  const entries = Array.from(activeSessions.values()).map((s) => ({
    userId: s.userId,
    provider: s.provider,
  }));
  await Promise.all(entries.map((e) => closeMcpSession(e.userId, e.provider)));
}

function evictOldestMcpSessionIfNeeded(): void {
  if (activeSessions.size < MAX_ACTIVE_SESSIONS) return;
  let oldestKey: string | null = null;
  let oldestTime = Infinity;
  for (const [k, s] of activeSessions.entries()) {
    if (s.lastUsedAt < oldestTime) {
      oldestTime = s.lastUsedAt;
      oldestKey = k;
    }
  }
  if (oldestKey) {
    const victim = activeSessions.get(oldestKey);
    activeSessions.delete(oldestKey);
    if (victim) {
      void victim.client.close().catch(() => {});
      void victim.transport.close().catch(() => {});
    }
  }
}

function findTool(tools: DiscoveredTool[], patterns: RegExp[]): DiscoveredTool | undefined {
  for (const pattern of patterns) {
    const match = tools.find((tool) => pattern.test(tool.name));
    if (match) return match;
  }
  return undefined;
}

function extractToolPayload(result: unknown): Record<string, unknown> | null {
  if (!result || typeof result !== 'object') return null;
  const obj = result as {
    structuredContent?: Record<string, unknown>;
    content?: Array<{ type?: string; text?: string }>;
  };

  if (obj.structuredContent && typeof obj.structuredContent === 'object') {
    return obj.structuredContent;
  }

  if (Array.isArray(obj.content)) {
    const textBlock = obj.content.find((c) => c.type === 'text' && typeof c.text === 'string');
    if (textBlock?.text) {
      try {
        const parsed = JSON.parse(textBlock.text) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {
        return { rawText: textBlock.text.slice(0, 500) };
      }
    }
  }
  return null;
}

export function inferCategoryFromQuery(query: string, fallback = 'Atta, Rice, Oil & Dals'): string {
  const q = query.toLowerCase();
  if (/diaper|baby wipe|baby soap|baby lotion|infant|formula/.test(q)) return 'Baby Care';
  if (/frozen|chicken|fish|mutton|prawn|nugget|sausage|sweet corn/.test(q)) return 'Frozen & Non-Veg';
  if (/detergent|dishwash|floor cleaner|garbage bag|tissue|foil|mop|broom|phenyl|harpic|vim/.test(q)) {
    return 'Cleaning & Household';
  }
  if (/soap|shampoo|toothpaste|face wash|handwash|conditioner|deodorant|lotion|body wash|brush/.test(q)) {
    return 'Personal Care & Bath';
  }
  if (/ketchup|mayonnaise|soy sauce|pickle|achar|spread|vinegar|chutney|dip|schezwan/.test(q)) {
    return 'Sauces & Spreads';
  }
  if (/chocolate|cake|cookie|ice cream|rusk|muffin|pastry|brownie|candy|mithai/.test(q)) {
    return 'Bakery & Sweet Tooth';
  }
  if (/tea|coffee|bournvita|horlicks|protein|matcha|health drink/.test(q)) {
    return 'Tea, Coffee & Health';
  }
  if (/cola|coke|pepsi|sprite|juice|coconut water|soda|lassi|energy drink|thums up|fanta|limca/.test(q)) {
    return 'Cold Drinks & Juices';
  }
  if (/chip|namkeen|biscuit|popcorn|makhana|kurkure|bhujia|cracker|wafer|snack/.test(q)) {
    return 'Snacks & Munchies';
  }
  if (/oat|cornflake|maggi|pasta|noodle|peanut butter|jam|honey|muesli|poha mix|upma|soup/.test(q)) {
    return 'Breakfast & Instant Food';
  }
  if (/turmeric|haldi|masala|jeera|cumin|coriander powder|chilli powder|almond|badam|cashew|kaju|raisin|walnut|pistachio|spice|dry fruit/.test(q)) {
    return 'Masala & Dry Fruits';
  }
  if (/milk|paneer|curd|dahi|butter|yogurt|cheese|ghee|bread|egg|bun|pav|cream/.test(q)) {
    return 'Dairy, Bread & Eggs';
  }
  if (/tomato|onion|potato|banana|apple|coriander|dhania|spinach|palak|carrot|lemon|chilli|ginger|garlic|capsicum|orange|mango|grape|veg|fruit/.test(q)) {
    return 'Fruits & Vegetables';
  }
  if (/atta|flour|rice|oil|salt|sugar|dal|lentil|besan|poha|suji|rava|maida|sooji/.test(q)) {
    return 'Atta, Rice, Oil & Dals';
  }
  return fallback;
}

export function chunkQueries<T>(items: T[], size: number): T[][] {
  const safeSize = Math.max(1, Math.floor(size));
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += safeSize) {
    out.push(items.slice(i, i + safeSize));
  }
  return out;
}

export function dedupeProductGroups(groups: ProductGroup[]): ProductGroup[] {
  const seenSkus = new Set<string>();
  const seenNameInCat = new Set<string>();
  const seenImageInCat = new Set<string>();
  const out: ProductGroup[] = [];
  for (const g of groups) {
    const skuKey = g.bestOffer?.externalSkuId ?? g.canonicalGroupId;
    if (seenSkus.has(skuKey)) continue;

    const catKey = (g.category ?? '').trim().toLowerCase();
    const normName = (g.name ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
    const nameKey = normName ? `${catKey}::${normName}` : '';
    if (nameKey && seenNameInCat.has(nameKey)) continue;

    const normImg = (g.bestOffer?.imageUrl || g.imageUrl || '').trim();
    const imgKey = normImg ? `${catKey}::${normImg}` : '';
    if (imgKey && seenImageInCat.has(imgKey)) continue;

    seenSkus.add(skuKey);
    if (nameKey) seenNameInCat.add(nameKey);
    if (imgKey) seenImageInCat.add(imgKey);
    out.push(g);
  }
  return out;
}

export function countGroupsByCategory(groups: ProductGroup[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const g of groups) {
    counts[g.category] = (counts[g.category] ?? 0) + 1;
  }
  return counts;
}

export function extractPastOrderProducts(
  payload: Record<string, unknown> | null,
): Array<Record<string, unknown>> {
  if (!payload) return [];
  const candidateLists = [payload.items, payload.products, payload.pastOrderItems, payload.data];
  for (const list of candidateLists) {
    if (Array.isArray(list)) {
      return list.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object');
    }
  }
  return [];
}

/**
 * Parses Zepto's plain-text `get_past_order_items` response into product names
 * (e.g. `"1. Garlic (ordered in 2 orders)"` -> `"Garlic"`).
 */
export function parsePastOrderNamesText(text: string): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const rawLine of text.split(/\r?\n/)) {
    const match = rawLine.trim().match(/^\d+\.\s+(.+?)(?:\s+\(ordered in\b.*)?$/i);
    if (!match) continue;
    const name = match[1].trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(name);
  }
  return names;
}

function isRateLimitedToolResult(result: unknown): boolean {
  if (!result || typeof result !== 'object') return false;
  const obj = result as {
    isError?: boolean;
    content?: Array<{ type?: string; text?: string }>;
  };
  const combinedText = Array.isArray(obj.content)
    ? obj.content.map((c) => (typeof c.text === 'string' ? c.text : '')).join('\n')
    : '';
  return /too many requests|rate limit|\b429\b/i.test(combinedText);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function inferBrandFromName(name: string): string {
  const trimmed = name.trim();
  const knownBrands = [
    'Country Delight',
    'Mother Dairy',
    'India Gate',
    'Harvest Gold',
    'Coca-Cola',
    'Tata Tea',
    'Tata Salt',
    'Aashirvaad',
    'Fortune',
    'Epigamia',
    'Farmley',
    'Chitale',
    'Amul',
    'Eggoz',
    'Maggi',
    'Britannia',
    'Parle',
    'Nestle',
    'Gokul',
    'Surya',
    'Tata',
  ];
  for (const brand of knownBrands) {
    if (trimmed.toLowerCase().startsWith(brand.toLowerCase())) return brand;
  }
  const firstWord = trimmed.split(/\s+/)[0];
  return firstWord && firstWord.length > 1 ? firstWord : 'Zepto';
}

function sanitizeHttpsImageUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (trimmed.startsWith('https://')) return trimmed;
  return '';
}

/**
 * Pure normalizer converting a live Zepto `search_products` entry (prices in PAISA)
 * into a ShopWithUs `ProductOffer` with authoritative UUID metadata.
 */
export function normalizeZeptoProduct(
  raw: Record<string, unknown>,
  fetchedAt: string,
  categoryHint = 'Groceries',
): ProductOffer | null {
  const productVariantId = String(raw.productVariantId ?? raw.id ?? '').trim();
  const storeProductId = String(raw.storeProductId ?? '').trim();
  const name = String(raw.name ?? '').trim();
  if (!productVariantId || !storeProductId || !name) return null;

  const pricePaisa = typeof raw.price === 'number' && Number.isFinite(raw.price) ? Math.round(raw.price) : 0;
  if (pricePaisa <= 0) return null;
  const rawMrpPaisa =
    typeof raw.mrp === 'number' && Number.isFinite(raw.mrp) ? Math.round(raw.mrp) : pricePaisa;
  const mrpPaisa = Math.max(pricePaisa, rawMrpPaisa);

  const sellingPrice = Math.round(pricePaisa) / 100;
  const mrp = Math.round(mrpPaisa) / 100;
  const packSize = typeof raw.packSize === 'string' && raw.packSize.trim() ? raw.packSize.trim() : '1 pack';
  const { unitPrice, unitLabel } = computeUnitPrice(sellingPrice, packSize);
  const availableQuantity =
    typeof raw.availableQuantity === 'number' && Number.isFinite(raw.availableQuantity)
      ? Math.max(0, Math.floor(raw.availableQuantity))
      : null;

  const stockStatus: StockStatus =
    availableQuantity === 0
      ? 'out_of_stock'
      : availableQuantity !== null && availableQuantity <= 4
        ? 'low_stock'
        : 'in_stock';
  const lowStockLabel =
    availableQuantity === 0
      ? 'Out of stock'
      : availableQuantity !== null && availableQuantity <= 4
        ? `Only ${availableQuantity} left`
        : null;

  const imageUrl = sanitizeHttpsImageUrl(raw.imageUrl);
  const cartProductId =
    typeof raw.cartProductId === 'string' && raw.cartProductId.trim()
      ? raw.cartProductId.trim()
      : productVariantId;
  const variantId =
    typeof raw.variantId === 'string' && raw.variantId.trim()
      ? raw.variantId.trim()
      : productVariantId;
  const isAd = Boolean(raw.isAd);

  const externalMeta: ExternalSkuMeta = {
    productVariantId,
    storeProductId,
    cartProductId,
    variantId,
    pricePaisa,
    mrpPaisa,
    isAd,
    availableQuantity,
  };

  return {
    id: `zepto-${productVariantId}`,
    provider: 'zepto',
    externalSkuId: productVariantId,
    canonicalGroupId: `zepto-${productVariantId}`,
    name,
    brand: inferBrandFromName(name),
    category: categoryHint,
    packSize,
    unitLabel,
    unitPrice,
    mrp,
    sellingPrice,
    discountPct: computeDiscountPct(mrp, sellingPrice),
    stockStatus,
    availableQty: availableQuantity,
    maxPurchasableQty: availableQuantity,
    lowStockLabel,
    etaMinutes: PROVIDER_META.zepto.baseEtaMinutes,
    imageUrl,
    deepLinkUrl: `https://www.zeptonow.com/search?query=${encodeURIComponent(name)}`,
    sourceType: 'live_mcp',
    fetchedAt,
    externalMeta,
  };
}

export interface ZeptoUpdateCartItem {
  productVariantId: string;
  storeProductId: string;
  quantity: number;
  name?: string;
  label?: string;
  price?: number | null;
  mrp?: number | null;
  imageUrl?: string | null;
  packSize?: string | null;
  availableQuantity?: number | null;
  isAd?: boolean;
  variantId?: string | null;
  cartProductId?: string | null;
}

/**
 * Shapes the exact payload required by Zepto's live `update_cart` MCP tool.
 * Rejects items that lack real `productVariantId` and `storeProductId` UUIDs.
 */
export function buildZeptoUpdateCartPayload(params: {
  deviceId: string;
  draftItems: DraftCartItem[];
  diff?: CartDiffEntry[];
  replaceCart?: boolean;
}): { deviceId: string; replaceCart: boolean; cartItems: ZeptoUpdateCartItem[] } {
  const { deviceId, draftItems, replaceCart = true } = params;

  if (draftItems.length === 0) {
    throw new Error(
      'Cannot sync an empty draft cart to Zepto via replaceCart (Zepto update_cart requires at least 1 item). Remove individual items or clear cart directly in Zepto.',
    );
  }

  const missingMeta = draftItems.filter(
    (item) => !item.externalMeta?.productVariantId || !item.externalMeta?.storeProductId,
  );
  if (missingMeta.length > 0) {
    const names = missingMeta.map((i) => i.name).slice(0, 3).join(', ');
    throw new Error(
      `Your Zepto draft cart has item(s) without live Zepto product IDs (${names}). Remove them, then add fresh products from the live Zepto catalog before syncing.`,
    );
  }

  const cartItems: ZeptoUpdateCartItem[] = draftItems.map((item) => {
    const meta = item.externalMeta!;
    const pricePaisa =
      typeof meta.pricePaisa === 'number' && meta.pricePaisa > 0
        ? Math.round(meta.pricePaisa)
        : Math.round(item.snapshotPrice * 100);
    const mrpPaisa =
      typeof meta.mrpPaisa === 'number' && meta.mrpPaisa > 0
        ? Math.round(meta.mrpPaisa)
        : Math.round(item.mrp * 100);

    return {
      productVariantId: meta.productVariantId,
      storeProductId: meta.storeProductId,
      quantity: item.qty,
      name: item.name,
      label: item.name,
      price: pricePaisa,
      mrp: mrpPaisa,
      imageUrl: item.imageUrl && item.imageUrl.startsWith('https://') ? item.imageUrl : null,
      packSize: item.packSize || null,
      availableQuantity:
        typeof meta.availableQuantity === 'number'
          ? meta.availableQuantity
          : item.maxPurchasableQty ?? null,
      isAd: Boolean(meta.isAd),
      variantId: meta.variantId ?? meta.productVariantId,
      cartProductId: meta.cartProductId ?? meta.productVariantId,
    };
  });

  return { deviceId, replaceCart, cartItems };
}

/**
 * Parses Zepto's live `view_cart` response (`{ items, isEmpty, totalItems }`), converting
 * paisa prices back to rupees cleanly and enriching missing display fields from draftItems.
 */
export function parseZeptoViewCartPayload(
  payload: Record<string, unknown>,
  draftItems: DraftCartItem[],
): RemoteCartSnapshot | null {
  if (!Array.isArray(payload.items)) return null;

  const draftByVariant = new Map<string, DraftCartItem>();
  for (const item of draftItems) {
    draftByVariant.set(item.externalSkuId, item);
    if (item.externalMeta?.productVariantId) {
      draftByVariant.set(item.externalMeta.productVariantId, item);
    }
  }

  const items: RemoteCartLineItem[] = payload.items
    .filter((raw): raw is Record<string, unknown> => Boolean(raw) && typeof raw === 'object')
    .map((raw) => {
      const pvid = String(raw.productVariantId ?? raw.externalSkuId ?? raw.skuId ?? raw.id ?? 'unknown');
      const matchedDraft = draftByVariant.get(pvid);
      const qty =
        typeof raw.quantity === 'number'
          ? raw.quantity
          : typeof raw.qty === 'number'
            ? raw.qty
            : 1;

      const rawPrice =
        typeof raw.price === 'number'
          ? raw.price
          : typeof raw.unitPrice === 'number'
            ? raw.unitPrice
            : null;
      const rawMrp = typeof raw.mrp === 'number' ? raw.mrp : rawPrice;

      // Zepto MCP stores `price` and `mrp` in paisa across search_products and update_cart.
      const unitPrice =
        rawPrice !== null
          ? Math.round(rawPrice) / 100
          : (matchedDraft?.snapshotPrice ?? 0);
      const mrp =
        rawMrp !== null
          ? Math.max(unitPrice, Math.round(rawMrp) / 100)
          : Math.max(unitPrice, matchedDraft?.mrp ?? unitPrice);

      const name =
        typeof raw.name === 'string' && raw.name.trim()
          ? raw.name.trim()
          : (matchedDraft?.name ?? pvid);
      const packSize =
        typeof raw.packSize === 'string' && raw.packSize.trim()
          ? raw.packSize.trim()
          : (matchedDraft?.packSize ?? '');
      const requestedQty = matchedDraft?.qty ?? qty;

      return {
        externalSkuId: pvid,
        name,
        packSize,
        qty,
        requestedQty,
        unitPrice,
        mrp,
        lineTotal: Math.round(unitPrice * qty * 100) / 100,
        cappedByStock: matchedDraft ? qty < matchedDraft.qty : false,
        note: matchedDraft && qty < matchedDraft.qty ? `Adjusted from ${matchedDraft.qty} to ${qty}` : null,
        deepLinkUrl:
          matchedDraft?.deepLinkUrl ??
          `https://www.zeptonow.com/search?query=${encodeURIComponent(name)}`,
      };
    });

  const bill = computeBill(
    'zepto',
    items.map((l) => ({ qty: l.qty, sellingPrice: l.unitPrice, mrp: l.mrp })),
  );

  return {
    provider: 'zepto',
    sourceType: 'live_mcp',
    items,
    bill,
    etaMinutes: PROVIDER_META.zepto.baseEtaMinutes,
    verifiedAt: new Date().toISOString(),
    checkoutUrl: getCheckoutUrl('zepto'),
    warnings: [],
  };
}

function buildFallbackSnapshot(
  provider: ProviderId,
  draftItems: DraftCartItem[],
  warning: string,
): RemoteCartSnapshot {
  const meta = PROVIDER_META[provider];
  const items: RemoteCartLineItem[] = draftItems.map((item) => ({
    externalSkuId: item.externalSkuId,
    name: item.name,
    packSize: item.packSize,
    qty: item.qty,
    requestedQty: item.qty,
    unitPrice: item.snapshotPrice,
    mrp: item.mrp,
    lineTotal: Math.round(item.snapshotPrice * item.qty * 100) / 100,
    cappedByStock: false,
    note: 'Not verified remotely',
    deepLinkUrl: item.deepLinkUrl,
  }));
  const bill = computeBill(
    provider,
    items.map((l) => ({ qty: l.qty, sellingPrice: l.unitPrice, mrp: l.mrp })),
  );

  return {
    provider,
    sourceType: 'live_mcp',
    items,
    bill,
    etaMinutes: meta.baseEtaMinutes,
    verifiedAt: new Date().toISOString(),
    checkoutUrl: getCheckoutUrl(provider),
    warnings: [warning],
  };
}

export function clearLiveCatalogCache(userId: string, provider: ProviderId = 'zepto'): void {
  const prefix = `${userId}:${provider}:`;
  for (const key of Array.from(liveCatalogCache.keys())) {
    if (key.startsWith(prefix)) liveCatalogCache.delete(key);
  }
}

async function applyPreferredLocationToSession(
  session: ActiveMcpSession,
  timeoutMs = MCP_OP_TIMEOUT_MS,
): Promise<ZeptoLocationSyncResult> {
  if (session.provider !== 'zepto') {
    return {
      status: 'not_connected',
      userPincode: null,
      zeptoSavedPostalCode: null,
      zeptoAddressLabel: session.addressLabel,
      pincodeMismatch: false,
      message: 'Non-Zepto provider session.',
    };
  }

  const userLoc = await dbStore.getDefaultLocation(session.userId);
  const saved = session.savedAddresses;
  const fallbackAddr = saved[0] ?? null;

  if (!userLoc) {
    if (fallbackAddr) {
      const selectAddrTool = findTool(session.tools, [/select_saved_address/i]);
      if (selectAddrTool) {
        await withTimeout(
          session.client.callTool({
            name: selectAddrTool.name,
            arguments: { addressId: fallbackAddr.id },
          }),
          timeoutMs,
          'zepto select_saved_address',
        ).catch(() => {});
      }
      session.addressId = fallbackAddr.id;
      session.addressLabel = fallbackAddr.label;
      session.postalCode = fallbackAddr.postalCode;
      session.zeptoSavedPostalCode = fallbackAddr.postalCode;
      session.pincodeMismatch = false;
      session.pincodeMessage = null;
    } else {
      session.addressId = null;
      session.addressLabel = null;
      session.postalCode = null;
      session.zeptoSavedPostalCode = null;
      session.pincodeMismatch = false;
      session.pincodeMessage = null;
    }
    return {
      status: 'no_local_location',
      userPincode: null,
      zeptoSavedPostalCode: fallbackAddr?.postalCode ?? null,
      zeptoAddressLabel: fallbackAddr?.label ?? null,
      pincodeMismatch: false,
      message: fallbackAddr?.postalCode
        ? `Add your delivery pincode above (currently browsing Zepto saved address ${fallbackAddr.postalCode}).`
        : 'Add a delivery location to match Zepto store availability.',
    };
  }

  // Case A: Exact pincode match on a saved Zepto address -> select it immediately!
  const matched = saved.find((addr) => addr.postalCode === userLoc.pincode);
  if (matched) {
    const selectAddrTool = findTool(session.tools, [/select_saved_address/i]);
    if (selectAddrTool) {
      await withTimeout(
        session.client.callTool({
          name: selectAddrTool.name,
          arguments: { addressId: matched.id },
        }),
        timeoutMs,
        'zepto select_saved_address',
      ).catch(() => {});
    }
    session.addressId = matched.id;
    session.addressLabel = matched.label ?? userLoc.label;
    session.postalCode = userLoc.pincode;
    session.zeptoSavedPostalCode = matched.postalCode;
    session.pincodeMismatch = false;
    session.pincodeMessage = null;
    clearLiveCatalogCache(session.userId, 'zepto');
    return {
      status: 'matched',
      userPincode: userLoc.pincode,
      zeptoSavedPostalCode: matched.postalCode,
      zeptoAddressLabel: matched.label,
      pincodeMismatch: false,
      message: `Synced Zepto to your selected pincode ${userLoc.pincode}.`,
    };
  }

  // Case B: Pincode mismatch — user's selected pincode takes precedence!
  if (
    typeof userLoc.lat === 'number' &&
    Number.isFinite(userLoc.lat) &&
    typeof userLoc.lng === 'number' &&
    Number.isFinite(userLoc.lng)
  ) {
    const svcTool = findTool(session.tools, [/get_location_serviceability/i]);
    const selectStoreTool = findTool(session.tools, [/select_store/i]);
    if (svcTool && selectStoreTool) {
      try {
        const svcRes = await withTimeout(
          session.client.callTool({
            name: svcTool.name,
            arguments: { latitude: userLoc.lat, longitude: userLoc.lng },
          }),
          timeoutMs,
          'zepto get_location_serviceability',
        );
        const svcPayload = extractToolPayload(svcRes);
        const rawStoreId =
          svcPayload?.storeId ??
          svcPayload?.store_id ??
          (svcPayload?.store && typeof svcPayload.store === 'object'
            ? (svcPayload.store as Record<string, unknown>).id ??
              (svcPayload.store as Record<string, unknown>).storeId
            : null);
        if (rawStoreId) {
          await withTimeout(
            session.client.callTool({
              name: selectStoreTool.name,
              arguments: {
                storeId: String(rawStoreId),
                latitude: userLoc.lat,
                longitude: userLoc.lng,
              },
            }),
            timeoutMs,
            'zepto select_store',
          );
          session.addressId = null;
          session.addressLabel = userLoc.label;
          session.postalCode = userLoc.pincode;
          session.zeptoSavedPostalCode = fallbackAddr?.postalCode ?? null;
          session.pincodeMismatch = false;
          session.pincodeMessage = `Zepto store switched to your selected location (${userLoc.pincode}).`;
          clearLiveCatalogCache(session.userId, 'zepto');
          return {
            status: 'store_selected',
            userPincode: userLoc.pincode,
            zeptoSavedPostalCode: fallbackAddr?.postalCode ?? null,
            zeptoAddressLabel: userLoc.label,
            pincodeMismatch: false,
            message: `Switched Zepto dark store to match your selected pincode ${userLoc.pincode}.`,
          };
        }
      } catch {
        // Fall through to honest mismatch warning below
      }
    }
  }

  session.addressId = fallbackAddr?.id ?? null;
  session.addressLabel = fallbackAddr?.label ?? null;
  session.postalCode = userLoc.pincode;
  session.zeptoSavedPostalCode = fallbackAddr?.postalCode ?? null;
  session.pincodeMismatch = true;
  const mismatchMsg = fallbackAddr?.postalCode
    ? `Your selected pincode (${userLoc.pincode}) does not match Zepto's saved address (${fallbackAddr.postalCode}). Your pincode takes precedence — add your GPS location or save a ${userLoc.pincode} address on Zepto to switch stores.`
    : `No saved Zepto address matches ${userLoc.pincode}. Add your GPS location or save this address on Zepto.`;
  session.pincodeMessage = mismatchMsg;
  clearLiveCatalogCache(session.userId, 'zepto');

  return {
    status: 'mismatch',
    userPincode: userLoc.pincode,
    zeptoSavedPostalCode: fallbackAddr?.postalCode ?? null,
    zeptoAddressLabel: fallbackAddr?.label ?? null,
    pincodeMismatch: true,
    message: mismatchMsg,
  };
}

export async function syncZeptoLocationPreference(
  userId: string,
): Promise<ZeptoLocationSyncResult> {
  const conn = await dbStore.getProviderConnection(userId, 'zepto');
  if (conn.status !== 'connected' || !conn.hasStoredCredentials) {
    clearLiveCatalogCache(userId, 'zepto');
    const userLoc = await dbStore.getDefaultLocation(userId);
    return {
      status: 'not_connected',
      userPincode: userLoc?.pincode ?? null,
      zeptoSavedPostalCode: null,
      zeptoAddressLabel: null,
      pincodeMismatch: false,
      message: 'Zepto is not connected. Connect via OAuth to sync delivery pincode.',
    };
  }
  try {
    return await runWithPersistentSession(userId, 'zepto', (session) =>
      applyPreferredLocationToSession(session, MCP_OP_TIMEOUT_MS),
    );
  } catch (err) {
    return {
      status: 'error',
      userPincode: (await dbStore.getDefaultLocation(userId))?.pincode ?? null,
      zeptoSavedPostalCode: null,
      zeptoAddressLabel: null,
      pincodeMismatch: false,
      message: err instanceof Error ? err.message : 'Could not sync pincode with Zepto.',
    };
  }
}

async function getOrCreateMcpSession(
  userId: string,
  provider: ProviderId,
  timeoutMs = MCP_OP_TIMEOUT_MS,
): Promise<ActiveMcpSession> {
  const key = sessionKey(userId, provider);
  const existing = activeSessions.get(key);
  if (existing && Date.now() - existing.lastUsedAt < SESSION_IDLE_MS) {
    existing.lastUsedAt = Date.now();
    return existing;
  }
  if (existing) {
    await closeMcpSession(userId, provider);
  }

  const inflight = sessionConnectLocks.get(key);
  if (inflight) return inflight;

  const connectPromise = (async (): Promise<ActiveMcpSession> => {
    const mcpUrl = getProviderMcpUrl(provider);
    if (!mcpUrl) {
      throw new Error(`${PROVIDER_META[provider].name} does not expose an official MCP endpoint.`);
    }

    const tokenResult = await ensureFreshBearerToken(userId, provider);
    if (!tokenResult.ok) {
      if (tokenResult.reauthRequired) {
        throw new ReauthRequiredError(provider, tokenResult.reason);
      }
      throw new Error(tokenResult.reason);
    }

    const fetchWithRetryAfter: typeof fetch = async (input, init) => {
      const maxAttempts = 3;
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        const res = await fetch(input, init);
        if (res.status !== 429 || attempt === maxAttempts) {
          return res;
        }
        const retryAfterRaw = res.headers.get('retry-after');
        let waitMs = 1500 * attempt;
        if (retryAfterRaw) {
          const seconds = Number(retryAfterRaw);
          if (Number.isFinite(seconds) && seconds > 0) {
            waitMs = Math.min(seconds * 1000, 30_000);
          } else {
            const targetDate = Date.parse(retryAfterRaw);
            if (!Number.isNaN(targetDate)) {
              waitMs = Math.min(Math.max(targetDate - Date.now(), 500), 30_000);
            }
          }
        }
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      }
      return fetch(input, init);
    };

    const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
      fetch: fetchWithRetryAfter,
      requestInit: {
        headers: {
          Authorization: `Bearer ${tokenResult.token}`,
          'User-Agent': 'ShopWithUs-MCP-Client/1.0',
        },
      },
    });

    const client = new Client(
      { name: 'shopwithus-server', version: '0.1.0' },
      { capabilities: {} },
    );

    try {
      await withTimeout(client.connect(transport), timeoutMs, `${provider} MCP connect`);
      const listed = await withTimeout(client.listTools(), timeoutMs, `${provider} listTools`);
      const tools: DiscoveredTool[] = listed.tools.map((t) => ({
        name: t.name,
        description: t.description,
      }));

      const session: ActiveMcpSession = {
        userId,
        provider,
        client,
        transport,
        tools,
        savedAddresses: [],
        addressId: null,
        addressLabel: null,
        postalCode: null,
        zeptoSavedPostalCode: null,
        pincodeMismatch: false,
        pincodeMessage: null,
        pastOrderPrimed: false,
        pastOrderGroups: [],
        pastOrderNames: [],
        lastUsedAt: Date.now(),
      };

      // Load saved addresses from Zepto MCP.
      const listAddrTool = findTool(tools, [/list.*saved.*address/i, /get.*address/i, /list.*address/i]);
      if (listAddrTool) {
        try {
          const addrResult = await withTimeout(
            client.callTool({ name: listAddrTool.name, arguments: {} }),
            timeoutMs,
            `${provider} ${listAddrTool.name}`,
          );
          const payload = extractToolPayload(addrResult);
          const list = Array.isArray(payload?.addresses)
            ? payload.addresses
            : Array.isArray(payload?.data)
              ? payload.data
              : [];
          for (const raw of list) {
            if (!raw || typeof raw !== 'object') continue;
            const entry = raw as Record<string, unknown>;
            const rawId = entry.id ?? entry.addressId ?? entry.address_id;
            if (!rawId) continue;
            session.savedAddresses.push({
              id: String(rawId),
              label: typeof entry.label === 'string' && entry.label.trim() ? entry.label.trim() : null,
              postalCode:
                typeof entry.postalCode === 'string' && entry.postalCode.trim()
                  ? entry.postalCode.trim()
                  : null,
            });
          }
        } catch {
          // Proceed cleanly; callers handle empty savedAddresses.
        }
      }

      if (provider === 'zepto') {
        await applyPreferredLocationToSession(session, timeoutMs);
      } else if (session.savedAddresses[0]) {
        session.addressId = session.savedAddresses[0].id;
        session.addressLabel = session.savedAddresses[0].label;
        session.postalCode = session.savedAddresses[0].postalCode;
      }

      if (provider === 'zepto') {
        const pastOrderTool = findTool(tools, [/get_past_order_items/i]);
        if (pastOrderTool) {
          try {
            const pastRes = await withTimeout(
              client.callTool({ name: pastOrderTool.name, arguments: {} }),
              timeoutMs,
              `${provider} ${pastOrderTool.name}`,
            );
            const pastPayload = extractToolPayload(pastRes);
            const rawPast = extractPastOrderProducts(pastPayload);
            if (rawPast.length > 0) {
              const fetchedAt = new Date().toISOString();
              const parsedPast: ProductGroup[] = [];
              for (const rawItem of rawPast) {
                const nameHint = String(rawItem.name ?? '');
                const offer = normalizeZeptoProduct(
                  rawItem,
                  fetchedAt,
                  inferCategoryFromQuery(nameHint, BUY_AGAIN_CATEGORY),
                );
                if (!offer) continue;
                cacheLiveOffer(session.userId, offer);
                parsedPast.push({
                  canonicalGroupId: offer.canonicalGroupId,
                  name: offer.name,
                  brand: offer.brand,
                  category: offer.category,
                  packSize: offer.packSize,
                  imageUrl: offer.imageUrl,
                  offers: [offer],
                  bestOffer: offer,
                  unitPriceBest: { price: offer.unitPrice, unitLabel: offer.unitLabel },
                });
              }
              session.pastOrderGroups = dedupeProductGroups(parsedPast);
            }
            const rawText = Array.isArray((pastRes as { content?: Array<{ type?: string; text?: string }> })?.content)
              ? ((pastRes as { content: Array<{ type?: string; text?: string }> }).content.find(
                  (c) => c.type === 'text' && typeof c.text === 'string',
                )?.text ?? '')
              : '';
            session.pastOrderNames = parsePastOrderNamesText(rawText);
          } catch {
            session.pastOrderGroups = [];
            session.pastOrderNames = [];
          }
          session.pastOrderPrimed = true;
        }
      }

      evictOldestMcpSessionIfNeeded();
      activeSessions.set(key, session);
      return session;
    } catch (err) {
      await client.close().catch(() => {});
      await transport.close().catch(() => {});
      throw err;
    } finally {
      sessionConnectLocks.delete(key);
    }
  })();

  sessionConnectLocks.set(key, connectPromise);
  return connectPromise;
}

function isAuthUnauthorizedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : '';
  return /\b401\b|unauthorized|invalid_token|token expired/i.test(msg);
}

function shouldRetrySessionError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : '';
  return /session|transport|closed|fetch failed|404|socket|reset|ECONN/i.test(msg);
}

/**
 * Runs an operation against the persistent per-provider MCP session, refreshing the OAuth
 * token once on 401/unauthorized or reconnecting once if the remote HTTP session closed.
 */
async function runWithPersistentSession<T>(
  userId: string,
  provider: ProviderId,
  operation: (session: ActiveMcpSession) => Promise<T>,
  timeoutMs = MCP_OP_TIMEOUT_MS,
): Promise<T> {
  const session = await getOrCreateMcpSession(userId, provider, timeoutMs);
  try {
    const result = await operation(session);
    session.lastUsedAt = Date.now();
    return result;
  } catch (err) {
    if (err instanceof ReauthRequiredError) throw err;

    if (isAuthUnauthorizedError(err)) {
      const refreshed = await ensureFreshBearerToken(userId, provider, { force: true });
      if (!refreshed.ok) {
        if (refreshed.reauthRequired) {
          throw new ReauthRequiredError(provider, refreshed.reason);
        }
        throw err;
      }
      await closeMcpSession(userId, provider);
      const freshSession = await getOrCreateMcpSession(userId, provider, timeoutMs);
      const result = await operation(freshSession);
      freshSession.lastUsedAt = Date.now();
      return result;
    }

    if (!shouldRetrySessionError(err)) throw err;
    await closeMcpSession(userId, provider);
    const freshSession = await getOrCreateMcpSession(userId, provider, timeoutMs);
    const result = await operation(freshSession);
    freshSession.lastUsedAt = Date.now();
    return result;
  }
}

export interface LiveCatalogResult {
  groups: ProductGroup[];
  categories: string[];
  page: number;
  hasMore: boolean;
  categoryCounts: Record<string, number>;
  partialFailures: number;
  rateLimited: boolean;
  addressLabel: string | null;
  postalCode: string | null;
  zeptoSavedPostalCode: string | null;
  pincodeMismatch: boolean;
  pincodeMessage: string | null;
}

export function extractProductsFromMultiPayload(
  payload: Record<string, unknown>,
  queries: string[],
): Array<{ raw: Record<string, unknown>; query: string }> {
  const out: Array<{ raw: Record<string, unknown>; query: string }> = [];

  // Zepto live MCP shape: { sections: [{ query, products, totalCount }], totalSections }
  if (Array.isArray(payload.sections)) {
    for (const entry of payload.sections) {
      if (!entry || typeof entry !== 'object') continue;
      const rec = entry as Record<string, unknown>;
      const q = typeof rec.query === 'string' ? rec.query : queries[0] ?? '';
      if (Array.isArray(rec.products)) {
        for (const p of rec.products) {
          if (p && typeof p === 'object') out.push({ raw: p as Record<string, unknown>, query: q });
        }
      }
    }
    return out;
  }

  if (Array.isArray(payload.results)) {
    for (const entry of payload.results) {
      if (!entry || typeof entry !== 'object') continue;
      const rec = entry as Record<string, unknown>;
      const q = typeof rec.query === 'string' ? rec.query : queries[0] ?? '';
      if (Array.isArray(rec.products)) {
        for (const p of rec.products) {
          if (p && typeof p === 'object') out.push({ raw: p as Record<string, unknown>, query: q });
        }
      }
    }
    if (out.length > 0) return out;
  }

  if (Array.isArray(payload.products)) {
    for (const p of payload.products) {
      if (p && typeof p === 'object') {
        out.push({ raw: p as Record<string, unknown>, query: String((p as Record<string, unknown>).name ?? queries[0] ?? '') });
      }
    }
    if (out.length > 0) return out;
  }

  // Handle map keyed by query string: { "milk": { products: [...] } } or { "milk": [...] }
  for (const [key, val] of Object.entries(payload)) {
    if (Array.isArray(val)) {
      for (const p of val) {
        if (p && typeof p === 'object' && 'storeProductId' in (p as Record<string, unknown>)) {
          out.push({ raw: p as Record<string, unknown>, query: key });
        }
      }
    } else if (val && typeof val === 'object' && Array.isArray((val as Record<string, unknown>).products)) {
      for (const p of (val as Record<string, unknown>).products as unknown[]) {
        if (p && typeof p === 'object') out.push({ raw: p as Record<string, unknown>, query: key });
      }
    }
  }
  return out;
}

async function fetchCategoryBatch(
  session: ActiveMcpSession,
  queries: string[],
  categoryByQuery: Map<string, string> | string,
  pageNumber: number,
  maxPerQuery: number,
  fetchedAt: string,
): Promise<{ items: ProductGroup[]; rawCount: number; failed: boolean; rateLimited: boolean }> {
  const resolveCategory = (queryStr: string): string => {
    if (typeof categoryByQuery === 'string') {
      return categoryByQuery || inferCategoryFromQuery(queryStr);
    }
    return categoryByQuery.get(queryStr.toLowerCase()) ?? inferCategoryFromQuery(queryStr);
  };

  const collected: Array<{ raw: Record<string, unknown>; category: string }> = [];
  let failed = false;
  let rateLimited = false;

  if (queries.length === 1) {
    try {
      const res = await withTimeout(
        session.client.callTool({
          name: 'search_products',
          arguments: { query: queries[0], pageNumber },
        }),
        MCP_OP_TIMEOUT_MS,
        `zepto search_products(${queries[0]}, p=${pageNumber})`,
      );
      if (isRateLimitedToolResult(res)) {
        return { items: [], rawCount: 0, failed: true, rateLimited: true };
      }
      const payload = extractToolPayload(res);
      const list = Array.isArray(payload?.products) ? payload.products : [];
      for (const p of list.slice(0, maxPerQuery)) {
        if (p && typeof p === 'object') {
          collected.push({
            raw: p as Record<string, unknown>,
            category: resolveCategory(queries[0]),
          });
        }
      }
    } catch (err) {
      if (err instanceof Error && /too many requests|rate limit|429/i.test(err.message)) {
        rateLimited = true;
      }
      failed = true;
    }
  } else {
    let multiSucceededWithSections = false;
    let multiItems: Array<{ raw: Record<string, unknown>; query: string }> = [];
    try {
      const multiRes = await withTimeout(
        session.client.callTool({
          name: 'search_multiple_products',
          arguments: { queries, pageNumber },
        }),
        MCP_OP_TIMEOUT_MS + 4_000,
        `zepto search_multiple_products(${queries.length} queries, p=${pageNumber})`,
      );
      if (isRateLimitedToolResult(multiRes)) {
        return { items: [], rawCount: 0, failed: true, rateLimited: true };
      }
      const payload = extractToolPayload(multiRes);
      if (payload) {
        if (Array.isArray(payload.sections)) {
          multiSucceededWithSections = true;
        }
        multiItems = extractProductsFromMultiPayload(payload, queries);
      }
    } catch (err) {
      if (err instanceof Error && /too many requests|rate limit|429/i.test(err.message)) {
        return { items: [], rawCount: 0, failed: true, rateLimited: true };
      }
      multiItems = [];
    }

    if (multiItems.length > 0 || multiSucceededWithSections) {
      const countByQuery = new Map<string, number>();
      for (const entry of multiItems) {
        const key = entry.query.toLowerCase();
        const count = countByQuery.get(key) ?? 0;
        if (count >= maxPerQuery) continue;
        countByQuery.set(key, count + 1);
        collected.push({
          raw: entry.raw,
          category: resolveCategory(entry.query),
        });
      }
    } else {
      // Only mark failed — do NOT flood Zepto with parallel search_products fallbacks
      failed = true;
    }
  }

  const groups: ProductGroup[] = [];
  for (const entry of collected) {
    const offer = normalizeZeptoProduct(entry.raw, fetchedAt, entry.category);
    if (!offer) continue;
    cacheLiveOffer(session.userId, offer);
    groups.push({
      canonicalGroupId: offer.canonicalGroupId,
      name: offer.name,
      brand: offer.brand,
      category: offer.category,
      packSize: offer.packSize,
      imageUrl: offer.imageUrl,
      offers: [offer],
      bestOffer: offer,
      unitPriceBest: { price: offer.unitPrice, unitLabel: offer.unitLabel },
    });
  }

  return { items: groups, rawCount: collected.length, failed, rateLimited };
}

/**
 * Fetches real live grocery products from Zepto MCP across all 14 categories
 * using gentle `search_multiple_products` batches (parsing `structuredContent.sections`),
 * plain-text `get_past_order_items` ("Buy Again"), deduplication by `productVariantId`,
 * and `pageNumber` pagination.
 */
export async function searchLiveZeptoCatalog(
  userId: string,
  params: {
    q?: string;
    category?: string;
    page?: number;
  },
): Promise<LiveCatalogResult> {
  const q = params.q?.trim() ?? '';
  const categoryRaw = params.category?.trim() ?? '';
  const categoryKey = categoryRaw ? categoryRaw.toLowerCase() : 'all';
  const page = Number.isFinite(params.page) && (params.page ?? 0) >= 0
    ? Math.min(Math.floor(params.page ?? 0), MAX_CATALOG_PAGE)
    : 0;
  const userLoc = await dbStore.getDefaultLocation(userId);
  const pincodeKey = userLoc?.pincode ?? 'none';
  const cacheKey = `${userId}:zepto:${pincodeKey}:${q.toLowerCase()}::${categoryKey}::p${page}`;

  const cached = liveCatalogCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < LIVE_CATALOG_CACHE_TTL_MS) {
    return {
      groups: cached.groups,
      categories: cached.categories,
      page: cached.page,
      hasMore: cached.hasMore,
      categoryCounts: cached.categoryCounts,
      partialFailures: cached.partialFailures,
      rateLimited: cached.rateLimited,
      addressLabel: cached.addressLabel,
      postalCode: cached.postalCode,
      zeptoSavedPostalCode: cached.zeptoSavedPostalCode,
      pincodeMismatch: cached.pincodeMismatch,
      pincodeMessage: cached.pincodeMessage,
    };
  }

  const isAllCategories = !q && (categoryKey === 'all' || !categoryRaw);
  const isBuyAgain = !q && categoryKey === BUY_AGAIN_CATEGORY.toLowerCase();

  const result = await runWithPersistentSession(
    userId,
    'zepto',
    async (session) => {
      const fetchedAt = new Date().toISOString();
      const hasBuyAgain = session.pastOrderGroups.length > 0 || session.pastOrderNames.length > 0;
      const baseCategories = hasBuyAgain
        ? [BUY_AGAIN_CATEGORY, ...CATALOG_CATEGORIES]
        : [...CATALOG_CATEGORIES];

      const collectedGroups: ProductGroup[] = [];
      let totalRawCount = 0;
      let partialFailures = 0;
      let rateLimited = false;

      if (isBuyAgain) {
        if (session.pastOrderGroups.length > 0) {
          collectedGroups.push(...(page === 0 ? session.pastOrderGroups : []));
          totalRawCount = collectedGroups.length;
        } else if (page === 0 && session.pastOrderNames.length > 0) {
          const names = session.pastOrderNames.slice(0, 7);
          const batch = await fetchCategoryBatch(session, names, BUY_AGAIN_CATEGORY, 0, 2, fetchedAt);
          collectedGroups.push(...batch.items);
          totalRawCount += batch.rawCount;
          if (batch.failed) partialFailures += 1;
          if (batch.rateLimited) rateLimited = true;
          if (batch.items.length > 0) {
            session.pastOrderGroups = dedupeProductGroups(batch.items);
          }
        }
      } else if (q) {
        const batch = await fetchCategoryBatch(session, [q], '', page, 20, fetchedAt);
        collectedGroups.push(...batch.items);
        totalRawCount += batch.rawCount;
        if (batch.failed) partialFailures += 1;
        if (batch.rateLimited) rateLimited = true;
      } else if (isAllCategories) {
        // Only 2 gentle `search_multiple_products` calls (7 categories each) for all 14 categories!
        const seedBatches = chunkQueries(ZEPTO_ALL_CATEGORY_SEED, 7);
        for (let i = 0; i < seedBatches.length; i += 1) {
          if (i > 0) await sleep(INITIAL_ALL_BATCH_DELAY_MS);
          const batchEntries = seedBatches[i];
          const queries = batchEntries.map((e) => e.query);
          const catMap = new Map(batchEntries.map((e) => [e.query.toLowerCase(), e.cat]));
          const batch = await fetchCategoryBatch(session, queries, catMap, page, 10, fetchedAt);
          collectedGroups.push(...batch.items);
          totalRawCount += batch.rawCount;
          if (batch.failed) partialFailures += 1;
          if (batch.rateLimited) {
            rateLimited = true;
            break;
          }
        }
        if (page === 0 && session.pastOrderGroups.length > 0) {
          collectedGroups.unshift(...session.pastOrderGroups);
        }
      } else {
        const queries = (ZEPTO_CATEGORY_QUERIES[categoryKey] ?? [categoryRaw]).slice(0, 8);
        const batch = await fetchCategoryBatch(session, queries, categoryRaw, page, 10, fetchedAt);
        collectedGroups.push(...batch.items);
        totalRawCount += batch.rawCount;
        if (batch.failed) partialFailures += 1;
        if (batch.rateLimited) rateLimited = true;
      }

      const groups = dedupeProductGroups(collectedGroups);
      const categoryCounts = countGroupsByCategory(groups);
      if (hasBuyAgain) {
        categoryCounts[BUY_AGAIN_CATEGORY] =
          session.pastOrderGroups.length > 0
            ? session.pastOrderGroups.length
            : session.pastOrderNames.length;
      }
      const hasMore = !isBuyAgain && !rateLimited && totalRawCount > 0 && page < MAX_CATALOG_PAGE;

      return {
        groups,
        categories: baseCategories,
        page,
        hasMore,
        categoryCounts,
        partialFailures,
        rateLimited,
        addressLabel: userLoc?.label ?? session.addressLabel,
        postalCode: userLoc?.pincode ?? session.postalCode,
        zeptoSavedPostalCode: session.zeptoSavedPostalCode,
        pincodeMismatch: session.pincodeMismatch,
        pincodeMessage: session.pincodeMessage,
      };
    },
    MCP_OP_TIMEOUT_MS + 10_000,
  );

  // Only cache non-empty, non-rate-limited results so recovery after throttling is immediate.
  if (!result.rateLimited && result.groups.length > 0) {
    liveCatalogCache.set(cacheKey, {
      groups: result.groups,
      categories: result.categories,
      page: result.page,
      hasMore: result.hasMore,
      categoryCounts: result.categoryCounts,
      partialFailures: result.partialFailures,
      rateLimited: result.rateLimited,
      fetchedAt: Date.now(),
      addressLabel: result.addressLabel,
      postalCode: result.postalCode,
      zeptoSavedPostalCode: result.zeptoSavedPostalCode,
      pincodeMismatch: result.pincodeMismatch,
      pincodeMessage: result.pincodeMessage,
    });

    // Populate non-PII public pincode price snapshots for near-real guest browsing.
    const snapshotPincode = result.postalCode ?? userLoc?.pincode;
    if (snapshotPincode) {
      const publicItems = result.groups.map((g) => ({
        externalSkuId: g.bestOffer.externalSkuId,
        name: g.name,
        brand: g.brand,
        packSize: g.packSize,
        imageUrl: g.imageUrl,
        category: g.category,
        price: g.bestOffer.sellingPrice,
        mrp: g.bestOffer.mrp,
      }));
      void dbStore.upsertPublicPriceSnapshots('zepto', snapshotPincode, publicItems).catch(() => {});
    }
  }

  return result;
}

/**
 * Real Phase 4 MCP client adapter implementing `ProviderCartAdapter`.
 * Keeps a persistent Streamable HTTP session per (userId, provider).
 */
export class McpProviderCartAdapter implements ProviderCartAdapter {
  constructor(
    public readonly userId: string,
    public readonly provider: ProviderId,
    private readonly timeoutMs: number = MCP_OP_TIMEOUT_MS,
  ) {}

  async searchCatalog(query: string): Promise<Record<string, unknown> | null> {
    try {
      return await runWithPersistentSession(
        this.userId,
        this.provider,
        async (session) => {
          const searchTool = findTool(session.tools, [
            /search.*product/i,
            /search.*item/i,
            /search/i,
            /catalog/i,
          ]);
          if (!searchTool) return null;

          const args: Record<string, unknown> =
            this.provider === 'zepto'
              ? { query, pageNumber: 0 }
              : session.addressId
                ? { query, addressId: session.addressId }
                : { query };

          const result = await withTimeout(
            session.client.callTool({ name: searchTool.name, arguments: args }),
            this.timeoutMs,
            `${this.provider} ${searchTool.name}`,
          );
          return extractToolPayload(result);
        },
        this.timeoutMs,
      );
    } catch (err) {
      await logAudit(this.userId, {
        provider: this.provider,
        action: `${this.provider}.mcp.search_unavailable`,
        policyDecision: 'info',
        summary: `Live MCP search fallback for ${PROVIDER_META[this.provider].name}: ${
          err instanceof Error ? err.message : 'unavailable'
        }`,
      });
      return null;
    }
  }

  async fetchRemoteCart(draftItems: DraftCartItem[] = []): Promise<RemoteCartSnapshot | null> {
    const cached = await dbStore.getRemoteCartSnapshot(this.userId, this.provider);
    try {
      return await runWithPersistentSession(
        this.userId,
        this.provider,
        async (session) => {
          const getCartTool = findTool(session.tools, [
            /get.*cart/i,
            /view.*cart/i,
            /fetch.*cart/i,
            /read.*cart/i,
            /^cart$/i,
          ]);
          if (!getCartTool) {
            return cached;
          }
          const result = await withTimeout(
            session.client.callTool({
              name: getCartTool.name,
              arguments:
                this.provider === 'zepto'
                  ? {}
                  : session.addressId
                    ? { addressId: session.addressId }
                    : {},
            }),
            this.timeoutMs,
            `${this.provider} ${getCartTool.name}`,
          );
          const payload = extractToolPayload(result);
          if (!payload) return cached;

          if (this.provider === 'zepto') {
            return parseZeptoViewCartPayload(payload, draftItems) ?? cached;
          }

          if (!Array.isArray(payload.items)) {
            return cached;
          }
          const items: RemoteCartLineItem[] = payload.items
            .filter((raw): raw is Record<string, unknown> => Boolean(raw) && typeof raw === 'object')
            .map((raw) => {
              const qty =
                typeof raw.qty === 'number'
                  ? raw.qty
                  : typeof raw.quantity === 'number'
                    ? raw.quantity
                    : 1;
              const unitPrice =
                typeof raw.unitPrice === 'number'
                  ? raw.unitPrice
                  : typeof raw.price === 'number'
                    ? raw.price
                    : 0;
              const mrp = typeof raw.mrp === 'number' ? raw.mrp : unitPrice;
              const skuId = String(raw.externalSkuId ?? raw.skuId ?? raw.id ?? 'unknown');
              return {
                externalSkuId: skuId,
                name: String(raw.name ?? raw.title ?? skuId),
                packSize: String(raw.packSize ?? ''),
                qty,
                requestedQty: qty,
                unitPrice,
                mrp,
                lineTotal: Math.round(unitPrice * qty * 100) / 100,
                cappedByStock: false,
                note: null,
                deepLinkUrl: getCheckoutUrl(this.provider),
              };
            });
          const bill = computeBill(
            this.provider,
            items.map((l) => ({ qty: l.qty, sellingPrice: l.unitPrice, mrp: l.mrp })),
          );
          return {
            provider: this.provider,
            sourceType: 'live_mcp',
            items,
            bill,
            etaMinutes: PROVIDER_META[this.provider].baseEtaMinutes,
            verifiedAt: new Date().toISOString(),
            checkoutUrl: getCheckoutUrl(this.provider),
            warnings: [],
          };
        },
        this.timeoutMs,
      );
    } catch (err) {
      await logAudit(this.userId, {
        provider: this.provider,
        action: `${this.provider}.mcp.fetch_cart_fallback`,
        policyDecision: 'info',
        summary: `${PROVIDER_META[this.provider].name} live MCP cart read fell back to cached snapshot: ${
          err instanceof Error ? err.message : 'unavailable'
        }`,
      });
      return cached;
    }
  }

  async applyMutationsAndVerify(
    draftItems: DraftCartItem[],
    diff: CartDiffEntry[],
  ): Promise<{ snapshot: RemoteCartSnapshot; hasConflict: boolean; summaryDetail: string }> {
    const meta = PROVIDER_META[this.provider];
    try {
      return await runWithPersistentSession(
        this.userId,
        this.provider,
        async (session) => {
          const updateTool = findTool(session.tools, [
            /sync.*cart/i,
            /update.*cart/i,
            /set.*cart/i,
            /add.*to.*cart/i,
            /cart.*update/i,
          ]);

          if (!updateTool) {
            const warning = `${meta.name} MCP server responded (${session.tools.length} tool${session.tools.length === 1 ? '' : 's'}) but did not advertise a cart mutation tool. Review links manually.`;
            return {
              snapshot: buildFallbackSnapshot(this.provider, draftItems, warning),
              hasConflict: true,
              summaryDetail: warning,
            };
          }

          if (this.provider === 'zepto') {
            const deviceId = await dbStore.getOrCreateProviderDeviceId(this.userId, 'zepto');
            const payload = buildZeptoUpdateCartPayload({
              deviceId,
              draftItems,
              diff,
              replaceCart: true,
            });

            const updateRes = await withTimeout(
              session.client.callTool({
                name: updateTool.name,
                arguments: payload,
              }),
              this.timeoutMs,
              `zepto ${updateTool.name}`,
            );

            // Re-fetch authoritative cart on the SAME persistent session via view_cart.
            const viewRes = await withTimeout(
              session.client.callTool({
                name: 'view_cart',
                arguments: {},
              }),
              this.timeoutMs,
              'zepto view_cart',
            );
            const viewPayload = extractToolPayload(viewRes);
            const parsedSnapshot = viewPayload
              ? parseZeptoViewCartPayload(viewPayload, draftItems)
              : null;

            const updateErr =
              updateRes && typeof updateRes === 'object' && 'isError' in updateRes && updateRes.isError;
            if (updateErr) {
              const errPayload = extractToolPayload(updateRes);
              const errMsg = String(errPayload?.rawText ?? errPayload?.error ?? 'Zepto update_cart rejected payload.');
              const warning = `Zepto update_cart returned an error: ${errMsg}`;
              return {
                snapshot: parsedSnapshot ?? buildFallbackSnapshot('zepto', draftItems, warning),
                hasConflict: true,
                summaryDetail: warning,
              };
            }

            if (parsedSnapshot) {
              // Align snapshot grand total with Zepto's REAL authoritative order total from get_payment_methods
              // so Review & Sync, Verified Snapshot, and Zepto Checkout always match to the exact paisa.
              if (parsedSnapshot.items.length > 0) {
                try {
                  const pmRes = await withTimeout(
                    session.client.callTool({ name: 'get_payment_methods', arguments: {} }),
                    this.timeoutMs,
                    'zepto get_payment_methods',
                  );
                  const pmParsed = parseZeptoPaymentMethodsText(extractRawText(pmRes));
                  if (pmParsed.orderTotal !== null && Number.isFinite(pmParsed.orderTotal)) {
                    const feeAndTaxTotal =
                      Math.round((pmParsed.orderTotal - parsedSnapshot.bill.itemTotal) * 100) / 100;
                    parsedSnapshot.bill = {
                      ...parsedSnapshot.bill,
                      deliveryFee: feeAndTaxTotal > 0 ? feeAndTaxTotal : 0,
                      handlingFee: 0,
                      smallCartFee: 0,
                      gstEstimate: 0,
                      grandTotal: pmParsed.orderTotal,
                    };
                  }
                } catch {
                  // Keep view_cart bill if get_payment_methods is temporarily unavailable.
                }
              }

              const sessionNote =
                'Your cart is synced with Zepto. Continue below to review the final bill and pay.';
              parsedSnapshot.warnings.push(sessionNote);
              if (parsedSnapshot.items.length === 0 && draftItems.length > 0) {
                parsedSnapshot.warnings.unshift(
                  'Zepto returned 0 items after updating your cart. Please retry checkout.',
                );
                return {
                  snapshot: parsedSnapshot,
                  hasConflict: true,
                  summaryDetail: 'Zepto returned 0 items after updating cart.',
                };
              }
              return {
                snapshot: parsedSnapshot,
                hasConflict: false,
                summaryDetail: `Verified ${parsedSnapshot.items.length} item${parsedSnapshot.items.length === 1 ? '' : 's'} in Zepto cart (₹${parsedSnapshot.bill.grandTotal.toFixed(2)}).`,
              };
            }

            const warning =
              'Zepto update_cart succeeded, but view_cart() did not return a parseable cart snapshot.';
            return {
              snapshot: buildFallbackSnapshot('zepto', draftItems, warning),
              hasConflict: true,
              summaryDetail: warning,
            };
          }

          // Generic MCP pipeline fallback for non-Zepto providers
          const mutations = diff
            .filter((entry) => entry.changeType !== 'unchanged')
            .map((entry) => ({
              skuId: entry.externalSkuId,
              qty: entry.requestedQty,
              quantity: entry.requestedQty,
              changeType: entry.changeType,
            }));

          await withTimeout(
            session.client.callTool({
              name: updateTool.name,
              arguments: session.addressId
                ? { addressId: session.addressId, selectedAddressId: session.addressId, items: mutations }
                : { items: mutations },
            }),
            this.timeoutMs,
            `${this.provider} ${updateTool.name}`,
          );

          const refreshed = await this.fetchRemoteCart(draftItems);
          if (refreshed) {
            return {
              snapshot: refreshed,
              hasConflict: refreshed.warnings.length > 0,
              summaryDetail: `Live MCP sync completed via ${updateTool.name} (${refreshed.items.length} item${refreshed.items.length === 1 ? '' : 's'}).`,
            };
          }

          const warning = `${meta.name} mutation call succeeded via ${updateTool.name}, but authoritative cart re-fetch returned no snapshot.`;
          return {
            snapshot: buildFallbackSnapshot(this.provider, draftItems, warning),
            hasConflict: true,
            summaryDetail: warning,
          };
        },
        this.timeoutMs,
      );
    } catch (err) {
      const rawReason = err instanceof Error ? err.message : 'Remote MCP endpoint refused connection';
      const hint = 'Draft items were preserved — review the message above and retry.';
      const warning = `${meta.name} live MCP sync could not complete (${rawReason.slice(0, 220)}). ${hint}`;
      await logAudit(this.userId, {
        provider: this.provider,
        action: `${this.provider}.mcp.sync_unavailable`,
        policyDecision: 'denied',
        summary: warning,
      });
      return {
        snapshot: buildFallbackSnapshot(this.provider, draftItems, warning),
        hasConflict: true,
        summaryDetail: warning,
      };
    }
  }
}

// ---- Zepto Live MCP Checkout Helpers (strictly HITL for real order confirm) ----

function extractRawText(result: unknown): string {
  if (!result || typeof result !== 'object') return '';
  const obj = result as { content?: Array<{ type?: string; text?: string }> };
  if (!Array.isArray(obj.content)) return '';
  return obj.content
    .filter((c) => c.type === 'text' && typeof c.text === 'string')
    .map((c) => c.text!)
    .join('\n')
    .trim();
}

export function extractSafePaymentUrl(value: unknown): string | null {
  const candidates: string[] = [];
  if (typeof value === 'string') {
    const matches = value.match(/https:\/\/[^\s)"'>]+/g);
    if (matches) candidates.push(...matches);
  } else if (value && typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    for (const key of ['paymentUrl', 'paymentLink', 'payment_url', 'payment_link', 'url', 'link']) {
      const v = rec[key];
      if (typeof v === 'string' && v.startsWith('https://')) {
        candidates.push(v);
      }
    }
    const serialized = JSON.stringify(rec);
    const matches = serialized.match(/https:\/\/[^\s)"'>\\]+/g);
    if (matches) candidates.push(...matches);
  }
  const preferred =
    candidates.find((url) => /pay|razorpay|zepto|checkout|upi/i.test(url)) ??
    candidates[0] ??
    null;
  if (!preferred) return null;
  try {
    const parsed = new URL(preferred);
    return parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export function parseZeptoPaymentMethodsText(text: string): ZeptoPaymentMethodsResponse {
  const totalMatch = text.match(/Order Total:\s*₹\s*([\d,]+(?:\.\d{1,2})?)/i);
  const itemsMatch = text.match(/Items in Cart:\s*(\d+)/i);
  const orderTotal = totalMatch ? Number(totalMatch[1].replace(/,/g, '')) : null;
  const totalItems = itemsMatch ? Number(itemsMatch[1]) : null;

  const methods: ZeptoPaymentMethodOption[] = [];
  if (/\(COD\)|create_order\b/i.test(text)) {
    methods.push({
      id: 'COD',
      toolName: 'create_order',
      label: 'Cash on Delivery',
      description: 'Pay with cash when your order is delivered.',
      available: true,
    });
  }
  if (/\(PAYMENT_LINK\)|create_online_payment_order\b/i.test(text)) {
    methods.push({
      id: 'PAYMENT_LINK',
      toolName: 'create_online_payment_order',
      label: 'Pay Online (UPI / Cards / Wallets)',
      description:
        'Pay online via a secure Zepto payment link. Supports UPI, credit/debit cards, net banking, and wallets.',
      available: true,
    });
  }

  const unavailableNotes: string[] = [];
  const unavailableBlock = text.split(/Unavailable methods:/i)[1];
  if (unavailableBlock) {
    for (const rawLine of unavailableBlock.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line.startsWith('-')) {
        unavailableNotes.push(line.replace(/^-\s*/, ''));
      } else if (/^IMPORTANT:/i.test(line) || /^Please ask/i.test(line)) {
        break;
      }
    }
  }

  return {
    orderTotal,
    totalItems,
    methods,
    unavailableNotes,
    rawSummary: text.slice(0, 1200),
  };
}

export async function getZeptoPaymentMethods(userId: string): Promise<ZeptoPaymentMethodsResponse> {
  return runWithPersistentSession(userId, 'zepto', async (session) => {
    const res = await withTimeout(
      session.client.callTool({ name: 'get_payment_methods', arguments: {} }),
      MCP_OP_TIMEOUT_MS,
      'zepto get_payment_methods',
    );
    const rawText = extractRawText(res);
    return parseZeptoPaymentMethodsText(rawText);
  });
}

/**
 * Places a real Zepto order (`confirmOrder: true`).
 * Callers MUST pass the Sentinel `order_place` policy gate with explicit `userApproved: true`.
 */
export async function placeZeptoOrder(
  userId: string,
  params: {
    paymentMethod: ZeptoPaymentMethodId;
    userAddressId?: string;
  },
): Promise<ZeptoOrderResult> {
  const toolName =
    params.paymentMethod === 'COD' ? 'create_order' : 'create_online_payment_order';

  return runWithPersistentSession(userId, 'zepto', async (session) => {
    const args: Record<string, unknown> = {
      confirmOrder: true,
      riderTip: 0,
      useZeptoCash: false,
    };
    const resolvedAddressId = params.userAddressId || session.addressId;
    if (resolvedAddressId) {
      args.userAddressId = resolvedAddressId;
    }

    const res = await withTimeout(
      session.client.callTool({ name: toolName, arguments: args }),
      MCP_OP_TIMEOUT_MS + 6_000,
      `zepto ${toolName} confirm`,
    );

    const payload = extractToolPayload(res);
    const rawText = extractRawText(res);
    const isError = Boolean(res && typeof res === 'object' && 'isError' in res && res.isError);

    if (isError) {
      const scopeReauthRequired = /scope|unauthorized|forbidden|permission|403|401/i.test(rawText);
      return {
        ok: false,
        paymentMethod: params.paymentMethod,
        orderId: null,
        paymentUrl: null,
        message: rawText.slice(0, 500) || `Zepto ${toolName} rejected the order confirmation.`,
        scopeReauthRequired,
        rawSummary: rawText.slice(0, 800),
      };
    }

    const orderIdRaw =
      payload?.orderId ??
      payload?.order_id ??
      payload?.id ??
      rawText.match(/order[\s_-]*id[:\s#]*([a-zA-Z0-9-]{8,})/i)?.[1] ??
      null;
    const orderId = orderIdRaw ? String(orderIdRaw) : null;
    const paymentUrl =
      params.paymentMethod === 'PAYMENT_LINK'
        ? extractSafePaymentUrl(payload ?? rawText) ?? extractSafePaymentUrl(rawText)
        : null;

    return {
      ok: true,
      paymentMethod: params.paymentMethod,
      orderId,
      paymentUrl,
      message:
        params.paymentMethod === 'PAYMENT_LINK'
          ? paymentUrl
            ? 'Zepto created your online payment link. Open it to finish payment securely, then check status.'
            : 'Zepto accepted the order request. Check payment link/status details below.'
          : 'Your Cash on Delivery order was placed on Zepto!',
      rawSummary: rawText.slice(0, 800),
    };
  });
}

export async function checkZeptoPaymentStatus(
  userId: string,
  orderId: string,
): Promise<ZeptoPaymentStatusResult> {
  return runWithPersistentSession(userId, 'zepto', async (session) => {
    const res = await withTimeout(
      session.client.callTool({
        name: 'check_payment_status',
        arguments: { orderId, poll: false },
      }),
      MCP_OP_TIMEOUT_MS,
      'zepto check_payment_status',
    );
    const payload = extractToolPayload(res);
    const rawText = extractRawText(res);
    const statusRaw = String(payload?.status ?? payload?.paymentStatus ?? payload?.state ?? '').trim();
    const paid =
      /paid|success|completed|confirmed|placed/i.test(statusRaw) ||
      /payment.*(success|completed|received)|paid/i.test(rawText);

    return {
      orderId,
      status: statusRaw || (paid ? 'PAID' : 'PENDING'),
      paid,
      message: rawText.slice(0, 500) || (statusRaw ? `Payment status: ${statusRaw}` : 'Checked status.'),
    };
  });
}

// ---- Readiness Report (Zero secrets) ----

export async function getMcpReadiness(userId?: string): Promise<
  Record<
    ProviderId,
    {
      endpoint: string | null;
      clientIdConfigured: boolean;
      connectionStatus: 'connected' | 'disconnected' | 'expired';
      hasStoredCredentials: boolean;
      liveSyncCapable: boolean;
    }
  >
> {
  const providers: ProviderId[] = ['zepto', 'blinkit'];
  const result = {} as Record<
    ProviderId,
    {
      endpoint: string | null;
      clientIdConfigured: boolean;
      connectionStatus: 'connected' | 'disconnected' | 'expired';
      hasStoredCredentials: boolean;
      liveSyncCapable: boolean;
    }
  >;

  for (const provider of providers) {
    const conn = userId ? await dbStore.getProviderConnection(userId, provider) : null;
    result[provider] = {
      endpoint: getProviderMcpUrl(provider),
      clientIdConfigured: Boolean(getProviderClientId(provider)),
      connectionStatus: conn?.status ?? 'disconnected',
      hasStoredCredentials: conn?.hasStoredCredentials ?? false,
      liveSyncCapable:
        provider !== 'blinkit' && Boolean(conn && conn.status === 'connected' && conn.hasStoredCredentials),
    };
  }
  return result;
}
