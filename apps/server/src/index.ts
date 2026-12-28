import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import {
  CATALOG_CATEGORIES,
  clampQuantity,
  computeBill,
  ConnectApiKeyInputSchema,
  CreateLocationInputSchema,
  PROVIDER_META,
  ProviderCartGroup,
  ProviderId,
  ProviderIdSchema,
  SetCartItemInputSchema,
  TriggerSyncInputSchema,
  UpdateLocationInputSchema,
  UpdatePermissionsInputSchema,
  ZeptoCheckoutConfirmInputSchema,
} from '@quicksync/shared';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import { config } from './config.js';
import {
  clearAllLocations,
  clearDraftCart,
  clearRemoteCartSnapshot,
  closeDatabase,
  createLocation,
  deleteLocation,
  getDatabasePath,
  getProviderConnection,
  getRemoteCartSnapshot,
  getSyncJob,
  listAuditLogs,
  listDraftCartItems,
  listLocations,
  listProviderConnections,
  pingDatabase,
  revokeProviderCredentials,
  setDefaultLocation,
  storeProviderEncryptedCredentials,
  updateLocation,
  updateProviderPermissions,
  upsertDraftCartItem,
  wipeAllUserData,
} from './db.js';

const PROVIDER_ORDER: ProviderId[] = ['zepto', 'blinkit'];

type CatalogSort = 'relevance' | 'lowest_price' | 'unit_price' | 'fastest_eta' | 'discount';
import { forwardGeocode, getActiveGeocoderProvider, reverseGeocode } from './geocoder.js';
import {
  checkZeptoPaymentStatus,
  clearLiveCatalogCache,
  closeAllMcpSessions,
  closeMcpSession,
  createOAuthStartSession,
  getCachedLiveOffer,
  getConnectionTokenMeta,
  getMcpReadiness,
  getZeptoPaymentMethods,
  handleOAuthCallback,
  normalizeIndianMobile,
  placeZeptoOrder,
  ReauthRequiredError,
  revokeProviderTokenRemote,
  searchLiveZeptoCatalog,
  syncZeptoLocationPreference,
} from './mcpClient.js';
import {
  armOAuthLoopbackListener,
  closeOAuthLoopbackListener,
} from './oauthLoopback.js';
import {
  createOriginGuard,
  createRateLimiter,
  createRequestLogger,
  createSecurityHeaders,
} from './middleware.js';
import { checkPolicy, logAudit } from './policy.js';
import { startCartSyncJob, subscribeJob } from './syncEngine.js';
import { encryptSecret, isVaultUsingEnvKey, maskSecret } from './vault.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const app = new Hono();

const PrivacyDeleteSchema = z.object({
  confirm: z.literal(true, {
    errorMap: () => ({ message: 'Explicit { confirm: true } is required to delete all user data.' }),
  }),
});

app.use('*', createRequestLogger({ isTest: config.isTest }));
app.use('*', createSecurityHeaders({ isProduction: config.isProduction }));
app.use(
  '/api/*',
  cors({
    origin: config.corsOrigins,
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization'],
    credentials: true,
  }),
);
app.use(
  '/api/*',
  createOriginGuard({
    allowedOrigins: config.corsOrigins,
    publicBaseOrigin: config.publicBaseOrigin,
  }),
);
app.use(
  '/api/*',
  createRateLimiter({
    maxRequests: config.rateLimitMax,
    windowMs: config.rateLimitWindowMs,
  }),
);

app.onError((err, c) => {
  console.error('[server] Unhandled error:', err);
  return c.json({ error: 'Internal server error' }, 500);
});

app.notFound((c) => {
  if (c.req.path.startsWith('/api/')) {
    return c.json({ error: 'Not found' }, 404);
  }
  return c.text('Not found', 404);
});

function buildCartResponse() {
  const allItems = listDraftCartItems();
  const connections = listProviderConnections();
  const connByProvider = new Map(connections.map((conn) => [conn.provider, conn]));

  const groups: ProviderCartGroup[] = PROVIDER_ORDER.map((provider) => {
    const items = allItems.filter((item) => item.provider === provider);
    const bill = computeBill(
      provider,
      items.map((item) => ({ qty: item.qty, sellingPrice: item.snapshotPrice, mrp: item.mrp })),
    );
    const remoteCartSnapshot = getRemoteCartSnapshot(provider);
    const conn = connByProvider.get(provider)!;

    return {
      provider,
      meta: PROVIDER_META[provider],
      items,
      bill,
      connectionStatus: conn.status,
      lastSyncedAt: remoteCartSnapshot?.verifiedAt ?? null,
      remoteCartSnapshot,
    };
  });

  const totalItems = allItems.reduce((sum, item) => sum + item.qty, 0);
  const totalDraftValue = Math.round(groups.reduce((sum, g) => sum + g.bill.grandTotal, 0) * 100) / 100;
  const totalSavings = Math.round(groups.reduce((sum, g) => sum + g.bill.itemSavings, 0) * 100) / 100;

  return { groups, totalItems, totalDraftValue, totalSavings };
}

function parseProviderParam(raw: string): ProviderId | null {
  const parsed = ProviderIdSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

const VALID_SORTS = new Set<CatalogSort>(['relevance', 'lowest_price', 'unit_price', 'fastest_eta', 'discount']);

// ---- Health & Local SVG Assets ----

app.get('/api/health', (c) => {
  return c.json({
    ok: true,
    name: 'ShopWithUs',
    service: 'shopwithus-server',
    mode: config.isProduction ? 'production' : 'live',
    env: config.nodeEnv,
    vaultEnvKeyConfigured: isVaultUsingEnvKey(),
    databasePath: getDatabasePath(),
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/ready', (c) => {
  const dbHealth = pingDatabase();
  const vaultEnvKeyConfigured = isVaultUsingEnvKey();
  const mcp = getMcpReadiness();
  const vaultReady = config.isProduction ? vaultEnvKeyConfigured : true;
  const ready = dbHealth.ok && vaultReady;

  return c.json(
    {
      ready,
      service: 'shopwithus-server',
      env: config.nodeEnv,
      checks: {
        sqlite: dbHealth,
        vault: {
          ok: vaultReady,
          envKeyConfigured: vaultEnvKeyConfigured,
          mode: vaultEnvKeyConfigured ? 'env_key' : 'dev_fallback',
        },
        mcp,
      },
      timestamp: new Date().toISOString(),
    },
    ready ? 200 : 503,
  );
});

// ---- Locations ----

app.get('/api/locations', (c) => {
  return c.json({ locations: listLocations() });
});

app.get('/api/locations/map-config', (c) => {
  const provider = getActiveGeocoderProvider();
  return c.json({
    provider,
    olaStyleUrl:
      provider === 'ola_maps'
        ? '/api/locations/ola-proxy/tiles/vector/v1/styles/default-light-standard/style.json'
        : null,
  });
});

// Secure server-side proxy strictly scoped to https://api.olamaps.io/tiles/
// Injects OLA_MAPS_API_KEY server-side so the key is never exposed to the browser.
app.get('/api/locations/ola-proxy/*', async (c) => {
  const apiKey = config.olaMapsApiKey;
  if (!apiKey) {
    return c.json({ error: 'OLA_MAPS_API_KEY is not configured.' }, 503);
  }
  const prefix = '/api/locations/ola-proxy/';
  const rawSubPath = c.req.path.startsWith(prefix)
    ? c.req.path.slice(prefix.length)
    : '';
  // Strict SSRF allowlist: only GET paths under tiles/ without traversal.
  if (!rawSubPath.startsWith('tiles/') || rawSubPath.includes('..') || rawSubPath.includes('\\')) {
    return c.json({ error: 'Invalid Ola Maps tile path.' }, 400);
  }

  const upstreamUrl = new URL(`https://api.olamaps.io/${rawSubPath}`);
  // Preserve safe upstream query params if any, never allowing caller to override api_key.
  const incomingUrl = new URL(c.req.url);
  incomingUrl.searchParams.forEach((value, key) => {
    if (key.toLowerCase() !== 'api_key') {
      upstreamUrl.searchParams.set(key, value);
    }
  });
  upstreamUrl.searchParams.set('api_key', apiKey);

  try {
    const upstreamHeaders: Record<string, string> = {
      'X-Request-Id': randomUUID(),
    };
    const reqOrigin = c.req.header('origin');
    const reqReferer = c.req.header('referer');
    if (reqOrigin) upstreamHeaders.Origin = reqOrigin;
    if (reqReferer) upstreamHeaders.Referer = reqReferer;
    // Derive Origin from Referer when same-origin GET omits Origin.
    if (!upstreamHeaders.Origin && reqReferer) {
      try {
        upstreamHeaders.Origin = new URL(reqReferer).origin;
      } catch {
        // Ignore malformed referer
      }
    }

    const upstream = await fetch(upstreamUrl.toString(), {
      headers: upstreamHeaders,
      signal: AbortSignal.timeout(10_000),
    });

    if (!upstream.ok) {
      return c.body(null, upstream.status as 400 | 401 | 403 | 404 | 502);
    }

    const contentType = upstream.headers.get('content-type') ?? 'application/octet-stream';
    if (rawSubPath.endsWith('style.json') && contentType.includes('json')) {
      const styleJson = (await upstream.json()) as {
        layers?: Array<{ id?: string; 'source-layer'?: string }>;
      };
      if (Array.isArray(styleJson.layers)) {
        styleJson.layers = styleJson.layers.filter(
          (layer) => layer['source-layer'] !== '3d_model' && layer.id !== '3d_model_data',
        );
      }
      return c.json(styleJson, 200, {
        'Cache-Control': 'public, max-age=300',
      });
    }

    const body = await upstream.arrayBuffer();

    return c.body(body, 200, {
      'Content-Type': contentType,
      'Cache-Control': rawSubPath.endsWith('.json')
        ? 'public, max-age=300'
        : 'public, max-age=3600',
    });
  } catch {
    return c.json({ error: 'Failed to reach Ola Maps tile server.' }, 502);
  }
});

app.get('/api/locations/geocode', async (c) => {
  const q = c.req.query('q') ?? '';
  const pincode = c.req.query('pincode') ?? '';
  const provider = getActiveGeocoderProvider();
  if (!q.trim() && !pincode.trim()) {
    return c.json({ results: [], provider });
  }
  try {
    const reqOrigin = c.req.header('origin');
    const reqReferer = c.req.header('referer');
    const derivedOrigin =
      reqOrigin ??
      (reqReferer
        ? (() => {
            try {
              return new URL(reqReferer).origin;
            } catch {
              return undefined;
            }
          })()
        : undefined);
    const results = await forwardGeocode(q, pincode, {
      origin: derivedOrigin,
      referer: reqReferer,
    });
    return c.json({ results, provider });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Geocoding failed.';
    return c.json({ error: message, provider }, 502);
  }
});

app.get('/api/locations/reverse', async (c) => {
  const lat = Number(c.req.query('lat'));
  const lng = Number(c.req.query('lng'));
  const provider = getActiveGeocoderProvider();
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return c.json({ error: 'Valid numeric lat and lng query parameters are required.' }, 400);
  }
  try {
    const reqOrigin = c.req.header('origin');
    const reqReferer = c.req.header('referer');
    const derivedOrigin =
      reqOrigin ??
      (reqReferer
        ? (() => {
            try {
              return new URL(reqReferer).origin;
            } catch {
              return undefined;
            }
          })()
        : undefined);
    const result = await reverseGeocode(lat, lng, {
      origin: derivedOrigin,
      referer: reqReferer,
    });
    return c.json({ result, provider });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Reverse geocoding failed.';
    return c.json({ error: message, provider }, 502);
  }
});

app.post('/api/locations', async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON payload' }, 400);
  }
  const parsed = CreateLocationInputSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.flatten() }, 400);
  }
  const location = createLocation(parsed.data);
  const zeptoSync = location.isDefault ? await syncZeptoLocationPreference() : null;
  logAudit({
    provider: 'system',
    action: 'location.created',
    policyDecision: 'info',
    summary: `Saved delivery location "${location.label}" (${location.pincode})`,
    details: {
      id: location.id,
      area: location.area,
      pincode: location.pincode,
      isDefault: location.isDefault,
      zeptoSyncStatus: zeptoSync?.status ?? null,
    },
  });
  return c.json({ location, zeptoSync }, 201);
});

app.patch('/api/locations/:id', async (c) => {
  const id = c.req.param('id');
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON payload' }, 400);
  }
  const parsed = UpdateLocationInputSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.flatten() }, 400);
  }
  const location = updateLocation(id, parsed.data);
  if (!location) {
    return c.json({ error: 'Location not found' }, 404);
  }
  clearLiveCatalogCache('zepto');
  const zeptoSync = location.isDefault ? await syncZeptoLocationPreference() : null;
  logAudit({
    provider: 'system',
    action: 'location.updated',
    policyDecision: 'info',
    summary: `Updated delivery location "${location.label}" (${location.pincode})`,
    details: {
      id: location.id,
      area: location.area,
      pincode: location.pincode,
      isDefault: location.isDefault,
      zeptoSyncStatus: zeptoSync?.status ?? null,
    },
  });
  return c.json({ location, zeptoSync });
});

app.patch('/api/locations/:id/default', async (c) => {
  const id = c.req.param('id');
  const location = setDefaultLocation(id);
  if (!location) {
    return c.json({ error: 'Location not found' }, 404);
  }
  const zeptoSync = await syncZeptoLocationPreference();
  logAudit({
    provider: 'system',
    action: 'location.default_changed',
    policyDecision: 'info',
    summary: `Switched active delivery location to "${location.label}" (${location.pincode})`,
    details: {
      id: location.id,
      area: location.area,
      pincode: location.pincode,
      zeptoSyncStatus: zeptoSync.status,
    },
  });
  return c.json({ location, zeptoSync });
});

app.delete('/api/locations/:id', async (c) => {
  const id = c.req.param('id');
  const deleted = deleteLocation(id);
  if (!deleted) {
    return c.json({ error: 'Location not found' }, 404);
  }
  clearLiveCatalogCache('zepto');
  const zeptoSync = await syncZeptoLocationPreference();
  logAudit({
    provider: 'system',
    action: 'location.deleted',
    policyDecision: 'info',
    summary: `Deleted saved delivery location (${id})`,
    details: { id, zeptoSyncStatus: zeptoSync.status },
  });
  return c.json({ deleted: true, zeptoSync });
});

app.delete('/api/locations', async (c) => {
  const removed = clearAllLocations();
  clearLiveCatalogCache('zepto');
  const zeptoSync = await syncZeptoLocationPreference();
  logAudit({
    provider: 'system',
    action: 'location.cleared_all',
    policyDecision: 'info',
    summary: `Cleared ${removed} saved delivery location${removed === 1 ? '' : 's'}.`,
    details: { removed, zeptoSyncStatus: zeptoSync.status },
  });
  return c.json({ cleared: removed, zeptoSync });
});

// ---- Catalog ----

app.get('/api/catalog', async (c) => {
  const q = c.req.query('q') ?? '';
  const category = c.req.query('category') ?? '';
  const providerRaw = c.req.query('provider');
  const sortRaw = c.req.query('sort') ?? 'relevance';
  const pageRaw = Number.parseInt(c.req.query('page') ?? '0', 10);
  const page = Number.isFinite(pageRaw) && pageRaw >= 0 ? pageRaw : 0;
  const sort: CatalogSort = VALID_SORTS.has(sortRaw as CatalogSort) ? (sortRaw as CatalogSort) : 'relevance';

  let provider: ProviderId | undefined;
  let allowedProviders: ProviderId[] = [];

  if (providerRaw && providerRaw !== 'all') {
    const valid = parseProviderParam(providerRaw);
    if (!valid) {
      return c.json({ error: 'Invalid provider parameter' }, 400);
    }
    const policy = checkPolicy(valid, 'read', {
      action: `${valid}.catalog.read`,
      details: { q, category, sort },
    });
    if (!policy.allowed) {
      return c.json({ error: policy.reason, decision: policy.decision }, policy.statusCode);
    }
    provider = valid;
    allowedProviders = [valid];
  } else {
    // Exclude any provider whose readPermission is explicitly denied/unapproved.
    for (const id of PROVIDER_ORDER) {
      const conn = getProviderConnection(id);
      if (conn.readPermission === 'allow') {
        allowedProviders.push(id);
      }
    }
    if (allowedProviders.length === 0) {
      logAudit({
        provider: 'system',
        action: 'catalog.read.blocked',
        policyDecision: 'denied',
        summary: 'All providers have read permission restricted in Sentinel policy settings.',
      });
      return c.json(
        { error: 'All providers have read access restricted. Update permissions in Settings.' },
        403,
      );
    }
  }

  // Query live Zepto MCP catalog when Zepto is connected & allowed.
  const zeptoConn = getProviderConnection('zepto');
  const wantsZeptoLive =
    zeptoConn.status === 'connected' &&
    zeptoConn.hasStoredCredentials &&
    allowedProviders.includes('zepto') &&
    (!provider || provider === 'zepto');

  if (wantsZeptoLive) {
    try {
      const live = await searchLiveZeptoCatalog({ q, category, page });
      const sorted = [...live.groups];
      switch (sort) {
        case 'lowest_price':
          sorted.sort((a, b) => a.bestOffer.sellingPrice - b.bestOffer.sellingPrice);
          break;
        case 'unit_price':
          sorted.sort((a, b) => a.unitPriceBest.price - b.unitPriceBest.price);
          break;
        case 'fastest_eta':
          sorted.sort((a, b) => a.bestOffer.etaMinutes - b.bestOffer.etaMinutes);
          break;
        case 'discount':
          sorted.sort((a, b) => b.bestOffer.discountPct - a.bestOffer.discountPct);
          break;
        default:
          break;
      }
      return c.json({
        groups: sorted,
        categories: live.categories,
        total: sorted.length,
        providers: PROVIDER_ORDER.map((id) => PROVIDER_META[id]),
        meta: {
          zeptoLive: true,
          zeptoError: null,
          page: live.page,
          hasMore: live.hasMore,
          categoryCounts: live.categoryCounts,
          partialFailures: live.partialFailures,
          rateLimited: live.rateLimited,
          zeptoAddressLabel: live.addressLabel,
          zeptoPostalCode: live.postalCode,
          zeptoSavedPostalCode: live.zeptoSavedPostalCode,
          pincodeMismatch: live.pincodeMismatch,
          pincodeMessage: live.pincodeMessage,
        },
      });
    } catch (err) {
      if (err instanceof ReauthRequiredError) {
        return c.json({ error: err.message, code: err.code }, 401);
      }
      const zeptoError =
        err instanceof Error ? err.message : 'Unable to reach live Zepto MCP catalog.';
      logAudit({
        provider: 'zepto',
        action: 'zepto.catalog.live_failed',
        policyDecision: 'info',
        summary: `Live Zepto MCP search failed: ${zeptoError}`,
      });
      return c.json({
        groups: [],
        categories: [...CATALOG_CATEGORIES],
        providers: PROVIDER_ORDER.map((id) => PROVIDER_META[id]),
        meta: {
          zeptoLive: false,
          zeptoError,
          page,
          hasMore: false,
          categoryCounts: {},
          partialFailures: 0,
          zeptoAddressLabel: null,
          zeptoPostalCode: null,
        },
      });
    }
  }

  return c.json({
    groups: [],
    categories: [...CATALOG_CATEGORIES],
    providers: PROVIDER_ORDER.map((id) => PROVIDER_META[id]),
    meta: {
      zeptoLive: false,
      zeptoError:
        zeptoConn.status !== 'connected'
          ? 'Zepto account is not connected. Connect via OAuth to load live products.'
          : null,
      zeptoAddressLabel: null,
      zeptoPostalCode: null,
    },
  });
});

app.get('/api/catalog/:groupId', (c) => {
  const groupId = c.req.param('groupId');
  const skuId = groupId.startsWith('zepto-') ? groupId.slice('zepto-'.length) : groupId;
  const offer = getCachedLiveOffer('zepto', skuId);
  if (!offer) {
    return c.json({ error: 'Product group not found' }, 404);
  }
  return c.json({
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
});

// ---- Draft Cart ----

app.get('/api/cart', (c) => {
  return c.json(buildCartResponse());
});

app.put('/api/cart/items', async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON payload' }, 400);
  }

  const parsed = SetCartItemInputSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.flatten() }, 400);
  }

  const { provider, externalSkuId, qty: requestedQty } = parsed.data;
  const existingDraft = listDraftCartItems(provider).find(
    (entry) => entry.externalSkuId === externalSkuId,
  );
  const liveOffer = getCachedLiveOffer(provider, externalSkuId);
  const resolvedOffer = liveOffer;

  if (!resolvedOffer && !existingDraft) {
    return c.json({ error: `SKU "${externalSkuId}" not found in live ${provider} catalog` }, 404);
  }

  // Allow removing legacy draft items cleanly even if not present in the live catalog cache.
  const base = resolvedOffer
    ? {
        provider: resolvedOffer.provider,
        externalSkuId: resolvedOffer.externalSkuId,
        canonicalGroupId: resolvedOffer.canonicalGroupId,
        name: resolvedOffer.name,
        brand: resolvedOffer.brand,
        packSize: resolvedOffer.packSize,
        imageUrl: resolvedOffer.imageUrl,
        snapshotPrice: resolvedOffer.sellingPrice,
        mrp: resolvedOffer.mrp,
        maxPurchasableQty: resolvedOffer.maxPurchasableQty,
        availableQty: resolvedOffer.availableQty,
        stockStatus: resolvedOffer.stockStatus,
        lowStockLabel: resolvedOffer.lowStockLabel,
        deepLinkUrl: resolvedOffer.deepLinkUrl,
        sourceType: resolvedOffer.sourceType,
        etaMinutes: resolvedOffer.etaMinutes,
        externalMeta: resolvedOffer.externalMeta ?? existingDraft?.externalMeta ?? null,
      }
    : {
        provider: existingDraft!.provider,
        externalSkuId: existingDraft!.externalSkuId,
        canonicalGroupId: existingDraft!.canonicalGroupId,
        name: existingDraft!.name,
        brand: existingDraft!.brand,
        packSize: existingDraft!.packSize,
        imageUrl: existingDraft!.imageUrl,
        snapshotPrice: existingDraft!.snapshotPrice,
        mrp: existingDraft!.mrp,
        maxPurchasableQty: existingDraft!.maxPurchasableQty,
        availableQty: existingDraft!.externalMeta?.availableQuantity ?? null,
        stockStatus: existingDraft!.stockStatus,
        lowStockLabel: existingDraft!.lowStockLabel,
        deepLinkUrl: existingDraft!.deepLinkUrl,
        sourceType: existingDraft!.sourceType,
        etaMinutes: existingDraft!.etaMinutes,
        externalMeta: existingDraft!.externalMeta ?? null,
      };

  const clampResult = clampQuantity(
    requestedQty,
    base.maxPurchasableQty,
    base.availableQty,
    base.stockStatus,
  );

  const previousQty = existingDraft?.qty ?? 0;

  const item = upsertDraftCartItem({
    provider: base.provider,
    externalSkuId: base.externalSkuId,
    canonicalGroupId: base.canonicalGroupId,
    name: base.name,
    brand: base.brand,
    packSize: base.packSize,
    imageUrl: base.imageUrl,
    qty: clampResult.qty,
    snapshotPrice: base.snapshotPrice,
    mrp: base.mrp,
    maxPurchasableQty: base.maxPurchasableQty,
    stockStatus: base.stockStatus,
    lowStockLabel: base.lowStockLabel,
    deepLinkUrl: base.deepLinkUrl,
    sourceType: base.sourceType,
    etaMinutes: base.etaMinutes,
    externalMeta: base.externalMeta,
  });

  if (previousQty !== clampResult.qty) {
    const actionLabel =
      clampResult.qty === 0
        ? `Removed "${base.name}" from ${PROVIDER_META[provider].name} draft cart`
        : previousQty === 0
          ? `Added ${clampResult.qty}x "${base.name}" to ${PROVIDER_META[provider].name} draft cart`
          : `Updated "${base.name}" qty ${previousQty} → ${clampResult.qty} in ${PROVIDER_META[provider].name} draft cart`;
    logAudit({
      provider,
      action: `${provider}.draft_cart.updated`,
      policyDecision: 'info',
      summary: clampResult.capped ? `${actionLabel} (clamped)` : actionLabel,
      details: {
        skuId: base.externalSkuId,
        previousQty,
        qty: clampResult.qty,
        clamped: clampResult.capped,
        sourceType: base.sourceType,
      },
    });
  }

  const cart = buildCartResponse();
  const group = cart.groups.find((g) => g.provider === provider)!;

  return c.json({
    item,
    group,
    clamped: clampResult.capped,
    reason: clampResult.reason,
  });
});

app.delete('/api/cart/:provider', (c) => {
  const provider = parseProviderParam(c.req.param('provider'));
  if (!provider) {
    return c.json({ error: 'Invalid provider' }, 400);
  }
  const removed = clearDraftCart(provider);
  logAudit({
    provider,
    action: `${provider}.draft_cart.cleared`,
    policyDecision: 'info',
    summary: `Cleared ${removed} draft cart item${removed === 1 ? '' : 's'} for ${PROVIDER_META[provider].name}.`,
  });
  return c.json({ cleared: removed, cart: buildCartResponse() });
});

// ---- Remote Cart & Sync Engine (with SSE) ----

app.get('/api/cart/remote/:provider', (c) => {
  const provider = parseProviderParam(c.req.param('provider'));
  if (!provider) {
    return c.json({ error: 'Invalid provider' }, 400);
  }
  const policy = checkPolicy(provider, 'read', { action: `${provider}.remote_cart.read` });
  if (!policy.allowed) {
    return c.json({ error: policy.reason, decision: policy.decision }, policy.statusCode);
  }
  const remoteCart = getRemoteCartSnapshot(provider);
  return c.json({ provider, remoteCart });
});

app.post('/api/cart/sync/:provider', async (c) => {
  const provider = parseProviderParam(c.req.param('provider'));
  if (!provider) {
    return c.json({ error: 'Invalid provider' }, 400);
  }

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON payload' }, 400);
  }

  const parsed = TriggerSyncInputSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.flatten() }, 400);
  }

  const policy = checkPolicy(provider, 'cart_write', {
    action: `${provider}.cart_sync.requested`,
    userApproved: parsed.data.userApproved,
    details: {
      approvalTimestamp: parsed.data.approvalTimestamp ?? null,
      note: parsed.data.note ?? null,
    },
  });

  if (!policy.allowed) {
    return c.json(
      { error: policy.reason, decision: policy.decision, permissionLevel: policy.permissionLevel },
      policy.statusCode,
    );
  }

  const job = startCartSyncJob(provider, true, parsed.data.note);
  return c.json({ jobId: job.id, job }, 202);
});

app.get('/api/cart/sync/:jobId', (c) => {
  const jobId = c.req.param('jobId');
  const job = getSyncJob(jobId);
  if (!job) {
    return c.json({ error: 'Sync job not found' }, 404);
  }
  return c.json({ job });
});

app.get('/api/cart/sync/:jobId/stream', (c) => {
  const jobId = c.req.param('jobId');
  const existing = getSyncJob(jobId);
  if (!existing) {
    return c.json({ error: 'Sync job not found' }, 404);
  }

  return streamSSE(c, async (stream) => {
    let closed = false;
    let resolveDone: (() => void) | null = null;
    const donePromise = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });

    let writeChain = Promise.resolve();
    const enqueue = (eventName: string, payload: unknown, closeAfter = false) => {
      writeChain = writeChain
        .then(async () => {
          if (closed) return;
          await stream.writeSSE({
            event: eventName,
            data: JSON.stringify(payload),
          });
          if (closeAfter) {
            closed = true;
            resolveDone?.();
          }
        })
        .catch(() => {
          closed = true;
          resolveDone?.();
        });
    };

    const unsubscribe = subscribeJob(jobId, (evt) => {
      if (evt.type === 'step') {
        enqueue('step', evt.data, false);
      } else {
        enqueue('done', evt.data, true);
      }
    });

    stream.onAbort(() => {
      closed = true;
      unsubscribe();
      resolveDone?.();
    });

    await donePromise;
    await writeChain;
    unsubscribe();
  });
});

// ---- Connections, Permissions & Encrypted Vault ----

app.get('/api/connections', (c) => {
  const connections = listProviderConnections().map((conn) => ({
    ...conn,
    ...getConnectionTokenMeta(conn.provider),
  }));
  return c.json({
    connections,
    vaultEnvKeyConfigured: isVaultUsingEnvKey(),
  });
});

app.patch('/api/connections/:provider/permissions', async (c) => {
  const provider = parseProviderParam(c.req.param('provider'));
  if (!provider) {
    return c.json({ error: 'Invalid provider' }, 400);
  }

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON payload' }, 400);
  }

  const parsed = UpdatePermissionsInputSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.flatten() }, 400);
  }

  const connection = updateProviderPermissions(provider, parsed.data);
  logAudit({
    provider,
    action: `${provider}.permissions.updated`,
    policyDecision: 'info',
    summary: `Updated ${connection.meta.name} permissions (read: ${connection.readPermission}, cart_write: ${connection.cartWritePermission}).`,
    details: {
      readPermission: connection.readPermission,
      cartWritePermission: connection.cartWritePermission,
    },
  });

  return c.json({ connection });
});

app.post('/api/connections/:provider/api-key', async (c) => {
  const provider = parseProviderParam(c.req.param('provider'));
  if (!provider) {
    return c.json({ error: 'Invalid provider' }, 400);
  }

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON payload' }, 400);
  }

  const parsed = ConnectApiKeyInputSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.flatten() }, 400);
  }

  // Encrypt strictly server-side with AES-256-GCM; never echo the raw key back.
  const encrypted = encryptSecret(
    JSON.stringify({
      type: 'api_key',
      key: parsed.data.apiKey,
      storedAt: new Date().toISOString(),
    }),
  );
  const masked = maskSecret(parsed.data.apiKey);
  const accountLabel = parsed.data.accountLabel?.trim() || `API Key (${masked})`;
  const connection = storeProviderEncryptedCredentials(provider, encrypted, accountLabel, null);

  logAudit({
    provider,
    action: `${provider}.credentials.stored`,
    policyDecision: 'info',
    summary: `Encrypted and stored API key (${masked}) for ${connection.meta.name} using AES-256-GCM.`,
    details: { maskedKey: masked, accountLabel },
  });

  return c.json({ connection });
});

const OAuthStartSchema = z
  .object({
    mobileNumber: z.string().max(24).optional(),
  })
  .optional();

app.post('/api/connections/:provider/auth/start', async (c) => {
  const provider = parseProviderParam(c.req.param('provider'));
  if (!provider) {
    return c.json({ error: 'Invalid provider' }, 400);
  }
  let mobileNumber: string | undefined;
  const contentType = c.req.header('content-type') ?? '';
  if (contentType.includes('application/json')) {
    let rawBody: unknown = undefined;
    try {
      const text = await c.req.text();
      if (text.trim()) {
        rawBody = JSON.parse(text);
      }
    } catch {
      return c.json({ error: 'Invalid JSON payload' }, 400);
    }
    const parsed = OAuthStartSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: 'Validation failed', issues: parsed.error.flatten() }, 400);
    }
    if (parsed.data?.mobileNumber && parsed.data.mobileNumber.trim()) {
      const normalized = normalizeIndianMobile(parsed.data.mobileNumber);
      if (!normalized) {
        return c.json(
          { error: 'Enter a valid 10-digit Indian mobile number (starting with 6-9).' },
          400,
        );
      }
      mobileNumber = normalized;
    }
  }

  const result = await createOAuthStartSession(provider, mobileNumber ? { mobileNumber } : undefined);
  let callbackMode: 'auto' | 'manual' = 'manual';
  let callbackNote: string | null = null;

  if (result.mode === 'ready' && result.redirectUri && provider === 'zepto') {
    const frontendBase = config.corsOrigins[0] ?? 'http://localhost:5173';
    const loopback = await armOAuthLoopbackListener({
      provider,
      redirectUri: result.redirectUri,
      frontendBaseUrl: frontendBase,
      onCallback: async ({ code, state, error, errorDescription }) => {
        if (error) {
          const msg = errorDescription ?? 'Authorization denied by provider.';
          logAudit({
            provider,
            action: `${provider}.oauth.callback_denied`,
            policyDecision: 'denied',
            summary: `${PROVIDER_META[provider].name} OAuth authorization denied: ${error}`,
          });
          return {
            ok: false,
            redirectUrl: `${frontendBase}/?tab=login&oauthError=${encodeURIComponent(msg)}`,
          };
        }
        if (!code || !state) {
          return {
            ok: false,
            redirectUrl: `${frontendBase}/?tab=login&oauthError=${encodeURIComponent(
              'Missing required OAuth "code" or "state" parameter.',
            )}`,
          };
        }
        const cbResult = await handleOAuthCallback(provider, code, state);
        if (!cbResult.ok) {
          return {
            ok: false,
            redirectUrl: `${frontendBase}/?tab=login&oauthError=${encodeURIComponent(
              cbResult.error ?? 'OAuth callback failed.',
            )}`,
          };
        }
        return {
          ok: true,
          redirectUrl: `${frontendBase}/?tab=shop&connected=${encodeURIComponent(provider)}`,
        };
      },
    });
    callbackMode = loopback.callbackMode;
    callbackNote = loopback.note;
  }

  const statusCode =
    result.mode === 'ready' || result.mode === 'setup_required'
      ? 200
      : result.mode === 'unsupported'
        ? 400
        : 502;
  return c.json({ ...result, callbackMode, callbackNote }, statusCode);
});

app.get('/api/connections/:provider/auth/callback', async (c) => {
  const provider = parseProviderParam(c.req.param('provider'));
  const acceptsHtml = (c.req.header('accept') ?? '').includes('text/html');
  const frontendBase = config.corsOrigins[0] ?? 'http://localhost:5173';

  if (!provider) {
    return c.json({ error: 'Invalid provider' }, 400);
  }

  const oauthError = c.req.query('error');
  if (oauthError) {
    const errorDescription = c.req.query('error_description') ?? 'Authorization denied by provider.';
    logAudit({
      provider,
      action: `${provider}.oauth.callback_denied`,
      policyDecision: 'denied',
      summary: `${PROVIDER_META[provider].name} OAuth authorization denied: ${oauthError}`,
    });
    if (acceptsHtml) {
      return c.redirect(
        `${frontendBase}/?tab=shop&oauthError=${encodeURIComponent(errorDescription)}`,
      );
    }
    return c.json({ ok: false, error: oauthError, description: errorDescription }, 400);
  }

  const code = c.req.query('code')?.trim();
  const state = c.req.query('state')?.trim();
  if (!code || !state) {
    const msg = 'Missing required OAuth "code" or "state" query parameter.';
    if (acceptsHtml) {
      return c.redirect(`${frontendBase}/?tab=shop&oauthError=${encodeURIComponent(msg)}`);
    }
    return c.json({ ok: false, error: msg }, 400);
  }

  const result = await handleOAuthCallback(provider, code, state);
  if (!result.ok) {
    if (acceptsHtml) {
      return c.redirect(
        `${frontendBase}/?tab=shop&oauthError=${encodeURIComponent(result.error ?? 'OAuth callback failed')}`,
      );
    }
    return c.json({ ok: false, error: result.error }, result.statusCode);
  }

  if (acceptsHtml) {
    return c.redirect(`${frontendBase}/?tab=shop&connected=${encodeURIComponent(provider)}`);
  }

  return c.json({
    ok: true,
    connection: result.connection,
    tokenType: result.tokenType,
    scope: result.scope,
    expiresAt: result.expiresAt,
  });
});

const ManualCallbackSchema = z.object({
  callbackUrl: z.string().min(4).max(2048),
  mobileNumber: z.string().max(24).optional(),
});

// Allows completing OAuth when a provider redirects to a whitelisted loopback URI like http://localhost/callback
// (port 80) where no local listener is bound. Parses `code` & `state` strictly server-side.
app.post('/api/connections/:provider/auth/manual-callback', async (c) => {
  const provider = parseProviderParam(c.req.param('provider'));
  if (!provider) {
    return c.json({ error: 'Invalid provider' }, 400);
  }

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON payload' }, 400);
  }

  const parsed = ManualCallbackSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.flatten() }, 400);
  }

  const rawInput = parsed.data.callbackUrl.trim();
  let params: URLSearchParams;
  try {
    if (rawInput.startsWith('http://') || rawInput.startsWith('https://')) {
      params = new URL(rawInput).searchParams;
    } else {
      const qs = rawInput.startsWith('?') ? rawInput.slice(1) : rawInput;
      params = new URLSearchParams(qs);
    }
  } catch {
    return c.json({ ok: false, error: 'Could not parse callback URL. Paste the full redirected URL.' }, 400);
  }

  const oauthError = params.get('error');
  if (oauthError) {
    return c.json(
      { ok: false, error: params.get('error_description') ?? oauthError },
      400,
    );
  }

  const code = params.get('code')?.trim();
  const state = params.get('state')?.trim();
  if (!code || !state) {
    return c.json(
      { ok: false, error: 'Callback URL is missing required "code" or "state" parameters.' },
      400,
    );
  }

  let mobileNumber: string | undefined;
  if (parsed.data.mobileNumber && parsed.data.mobileNumber.trim()) {
    const normalized = normalizeIndianMobile(parsed.data.mobileNumber);
    if (!normalized) {
      return c.json(
        { ok: false, error: 'Enter a valid 10-digit Indian mobile number (starting with 6-9).' },
        400,
      );
    }
    mobileNumber = normalized;
  }

  const result = await handleOAuthCallback(
    provider,
    code,
    state,
    mobileNumber ? { mobileNumber } : undefined,
  );
  if (!result.ok) {
    return c.json({ ok: false, error: result.error }, result.statusCode);
  }

  return c.json({
    ok: true,
    connection: result.connection,
    tokenType: result.tokenType,
    scope: result.scope,
    expiresAt: result.expiresAt,
  });
});

app.delete('/api/connections/:provider', async (c) => {
  const provider = parseProviderParam(c.req.param('provider'));
  if (!provider) {
    return c.json({ error: 'Invalid provider' }, 400);
  }
  const remoteRevoke = await revokeProviderTokenRemote(provider);
  await closeMcpSession(provider);
  const connection = revokeProviderCredentials(provider, 'disconnected');

  logAudit({
    provider,
    action: `${provider}.credentials.revoked`,
    policyDecision: 'info',
    summary: `Revoked stored credentials for ${connection.meta.name} (status: ${connection.status}).`,
    details: { remoteRevoke },
  });

  return c.json({ connection, remoteRevoke });
});

// ---- Privacy Data Deletion (App-Review Compliance) ----

app.post('/api/privacy/delete-all', async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON payload' }, 400);
  }
  const parsed = PrivacyDeleteSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.flatten() }, 400);
  }

  const wiped = wipeAllUserData();
  return c.json({
    ok: true,
    message: 'All draft carts, remote snapshots, sync jobs, OAuth tokens/sessions, and audit logs have been wiped.',
    wiped,
    timestamp: new Date().toISOString(),
  });
});

// ---- Zepto Live MCP Checkout (Strictly HITL-Gated) ----

app.get('/api/zepto/payment-methods', async (c) => {
  const policy = checkPolicy('zepto', 'read', {
    action: 'zepto.checkout.payment_methods',
  });
  if (!policy.allowed) {
    return c.json({ error: policy.reason, decision: policy.decision }, policy.statusCode);
  }
  try {
    const result = await getZeptoPaymentMethods();
    return c.json(result);
  } catch (err) {
    if (err instanceof ReauthRequiredError) {
      return c.json({ error: err.message, code: err.code }, 401);
    }
    const message = err instanceof Error ? err.message : 'Unable to fetch Zepto payment methods.';
    return c.json({ error: message }, 502);
  }
});

app.post('/api/zepto/checkout/confirm', async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON payload' }, 400);
  }
  const parsed = ZeptoCheckoutConfirmInputSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.flatten() }, 400);
  }

  const policy = checkPolicy('zepto', 'order_place', {
    action: 'zepto.checkout.order_place',
    userApproved: parsed.data.userApproved,
    details: {
      paymentMethod: parsed.data.paymentMethod,
      confirmedTotal: parsed.data.confirmedTotal,
      approvalTimestamp: parsed.data.approvalTimestamp ?? null,
    },
  });
  if (!policy.allowed) {
    return c.json(
      { error: policy.reason, decision: policy.decision, permissionLevel: policy.permissionLevel },
      policy.statusCode,
    );
  }

  try {
    const result = await placeZeptoOrder({
      paymentMethod: parsed.data.paymentMethod,
      userAddressId: parsed.data.userAddressId,
    });
    let cartReset = false;
    if (result.ok && result.paymentMethod === 'COD') {
      const removedItems = clearDraftCart('zepto');
      clearRemoteCartSnapshot('zepto');
      cartReset = true;
      logAudit({
        provider: 'zepto',
        action: 'zepto.cart.reset_after_order',
        policyDecision: 'info',
        summary: `Cleared ${removedItems} draft cart item${removedItems === 1 ? '' : 's'} and remote snapshot after COD order placement.`,
        details: { orderId: result.orderId },
      });
    }
    logAudit({
      provider: 'zepto',
      action: result.ok ? 'zepto.checkout.order_placed' : 'zepto.checkout.order_failed',
      policyDecision: result.ok ? 'allowed' : 'denied',
      summary: result.ok
        ? `Real Zepto order placed (${result.paymentMethod}${result.orderId ? `, order ${result.orderId}` : ''}, ₹${parsed.data.confirmedTotal}).`
        : `Zepto order confirmation failed: ${result.message.slice(0, 140)}`,
      details: {
        paymentMethod: result.paymentMethod,
        orderId: result.orderId,
        hasPaymentUrl: Boolean(result.paymentUrl),
        scopeReauthRequired: Boolean(result.scopeReauthRequired),
        cartReset,
      },
    });
    return c.json({ ...result, cartReset }, result.ok ? 200 : 422);
  } catch (err) {
    if (err instanceof ReauthRequiredError) {
      return c.json({ ok: false, error: err.message, code: err.code }, 401);
    }
    const message = err instanceof Error ? err.message : 'Unable to place Zepto order.';
    return c.json({ ok: false, error: message }, 502);
  }
});

app.get('/api/zepto/orders/:orderId/payment-status', async (c) => {
  const orderId = c.req.param('orderId').trim();
  if (!orderId || orderId.length > 128) {
    return c.json({ error: 'Invalid orderId' }, 400);
  }
  const policy = checkPolicy('zepto', 'read', {
    action: 'zepto.checkout.payment_status',
    details: { orderId },
  });
  if (!policy.allowed) {
    return c.json({ error: policy.reason, decision: policy.decision }, policy.statusCode);
  }
  try {
    const status = await checkZeptoPaymentStatus(orderId);
    let cartReset = false;
    if (status.paid) {
      const removedItems = clearDraftCart('zepto');
      clearRemoteCartSnapshot('zepto');
      cartReset = true;
      logAudit({
        provider: 'zepto',
        action: 'zepto.cart.reset_after_payment',
        policyDecision: 'info',
        summary: `Payment confirmed for order ${orderId}; cleared ${removedItems} draft cart item${removedItems === 1 ? '' : 's'} and reset payment snapshot.`,
        details: { orderId, status: status.status },
      });
    }
    return c.json({ ...status, cartReset });
  } catch (err) {
    if (err instanceof ReauthRequiredError) {
      return c.json({ error: err.message, code: err.code }, 401);
    }
    const message = err instanceof Error ? err.message : 'Unable to check Zepto payment status.';
    return c.json({ error: message }, 502);
  }
});

// ---- Audit Logs ----

app.get('/api/audit-logs', (c) => {
  const limitRaw = c.req.query('limit');
  const limit = limitRaw ? Number.parseInt(limitRaw, 10) : 50;
  const logs = listAuditLogs(Number.isFinite(limit) ? limit : 50);
  return c.json({ logs });
});

// ---- Optional Single-Container Static SPA Serving ----

if (config.serveStatic) {
  const webDistAbs = join(__dirname, '..', '..', 'web', 'dist');
  if (existsSync(webDistAbs)) {
    const relativeRoot = relative(process.cwd(), webDistAbs) || '.';
    app.use('/*', serveStatic({ root: relativeRoot }));
    app.get('*', (c, next) => {
      if (c.req.path.startsWith('/api/')) {
        return next();
      }
      return serveStatic({ root: relativeRoot, path: 'index.html' })(c, next);
    });
    console.log(`[ShopWithUs server] Serving static SPA from ${webDistAbs}`);
  } else {
    console.warn(`[ShopWithUs server] SERVE_STATIC=true but ${webDistAbs} does not exist.`);
  }
}

// ---- Start Server & Graceful Shutdown ----

const server = serve(
  {
    fetch: app.fetch,
    port: config.port,
  },
  (info) => {
    console.log(`[ShopWithUs server] listening on http://localhost:${info.port} (${config.nodeEnv})`);
    console.log(`[ShopWithUs server] SQLite DB: ${getDatabasePath()}`);
  },
);

let shuttingDown = false;
function gracefulShutdown(signal: NodeJS.Signals): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[ShopWithUs server] Received ${signal}, shutting down cleanly...`);

  const forceExit = setTimeout(() => {
    console.error('[ShopWithUs server] Forced shutdown after timeout.');
    closeDatabase();
    process.exit(1);
  }, 5_000);
  forceExit.unref();

  server.close(() => {
    clearTimeout(forceExit);
    void Promise.all([closeAllMcpSessions(), closeOAuthLoopbackListener()]).finally(() => {
      closeDatabase();
      console.log('[ShopWithUs server] HTTP server, MCP sessions, loopback listener, and SQLite closed cleanly.');
      process.exit(0);
    });
  });
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
