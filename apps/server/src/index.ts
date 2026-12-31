import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import {
  AuthUser,
  CATALOG_CATEGORIES,
  clampQuantity,
  computeBill,
  ConnectApiKeyInputSchema,
  CreateLocationInputSchema,
  ForgotPasswordInputSchema,
  LoginInputSchema,
  OtpSendInputSchema,
  OtpVerifyInputSchema,
  PROVIDER_META,
  ProviderCartGroup,
  ProviderId,
  ProviderIdSchema,
  ResetPasswordInputSchema,
  SetCartItemInputSchema,
  SignupInputSchema,
  TriggerSyncInputSchema,
  TwoFactorDisableInputSchema,
  TwoFactorEnableInputSchema,
  TwoFactorVerifyInputSchema,
  UpdateLocationInputSchema,
  UpdatePermissionsInputSchema,
  ZeptoCheckoutConfirmInputSchema,
} from '@quicksync/shared';
import { Context, Hono } from 'hono';
import { cors } from 'hono/cors';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import {
  type AuthEnv,
  clearSessionCookie,
  createAuthSessionMiddleware,
  rotateSessionCookie,
} from './authSession.js';
import { config } from './config.js';
import { dbStore, getDatabasePath } from './db.js';
import { buildGuestCatalog, findGuestCatalogOffer, getGuestSeedBySku } from './guestCatalog.js';
import { renderSkuArtSvg } from './skuArt.js';
import { forwardGeocode, getActiveGeocoderProvider, reverseGeocode } from './geocoder.js';
import {
  closeAllMcpSessions,
  getCachedLiveOffer,
  getMcpReadiness,
  normalizeIndianMobile,
  ReauthRequiredError,
  sanitizeReturnToPath,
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
import { getStoreAdapter } from './providers/registry.js';
import { startCartSyncJob, subscribeJob } from './syncEngine.js';
import {
  generateOtpCode,
  hashOtpCode,
  hashPassword,
  sendEmailOtp,
  sendSmsOtp,
  verifyOtpCode,
  verifyPassword,
} from './userAuth.js';
import {
  buildOtpAuthUri,
  consumeRecoveryCode,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  signPending2faToken,
  verifyPending2faToken,
  verifyTotpCode,
} from './totp.js';
import { encryptSecret, decryptSecret, isVaultUsingEnvKey, maskSecret } from './vault.js';

const PROVIDER_ORDER: ProviderId[] = ['zepto', 'instamart', 'blinkit'];

type CatalogSort = 'relevance' | 'lowest_price' | 'unit_price' | 'fastest_eta' | 'discount';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const app = new Hono<AuthEnv>();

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
  createAuthSessionMiddleware(dbStore, {
    isProduction: config.isProduction,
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

async function buildCartResponse(userId: string) {
  const allItems = await dbStore.listDraftCartItems(userId);
  const connections = await dbStore.listProviderConnections(userId);
  const connByProvider = new Map(connections.map((conn) => [conn.provider, conn]));

  const groups: ProviderCartGroup[] = await Promise.all(
    PROVIDER_ORDER.map(async (provider) => {
      const items = allItems.filter((item) => item.provider === provider);
      const bill = computeBill(
        provider,
        items.map((item) => ({ qty: item.qty, sellingPrice: item.snapshotPrice, mrp: item.mrp })),
      );
      const remoteCartSnapshot = await dbStore.getRemoteCartSnapshot(userId, provider);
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
    }),
  );

  const totalItems = allItems.reduce((sum, item) => sum + item.qty, 0);
  const totalDraftValue = Math.round(groups.reduce((sum, g) => sum + g.bill.grandTotal, 0) * 100) / 100;
  const totalSavings = Math.round(groups.reduce((sum, g) => sum + g.bill.itemSavings, 0) * 100) / 100;

  return { groups, totalItems, totalDraftValue, totalSavings };
}

function parseProviderParam(raw: string | undefined): ProviderId | null {
  if (!raw) return null;
  const parsed = ProviderIdSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

const VALID_SORTS = new Set<CatalogSort>(['relevance', 'lowest_price', 'unit_price', 'fastest_eta', 'discount']);

app.get('/sku-art/:file', (c) => {
  const file = c.req.param('file') ?? '';
  const sku = file.endsWith('.svg') ? file.slice(0, -4) : file;
  const seed = getGuestSeedBySku(sku);
  if (!seed) {
    return c.text('Not found', 404);
  }
  const svg = renderSkuArtSvg(seed);
  return c.body(svg, 200, {
    'Content-Type': 'image/svg+xml; charset=utf-8',
    'Cache-Control': 'public, max-age=86400',
  });
});

// ---- Health & Local SVG Assets ----

app.get('/api/health', (c) => {
  return c.json({
    ok: true,
    name: 'ShopWithUs',
    service: 'shopwithus-server',
    mode: config.isProduction ? 'production' : 'live',
    env: config.nodeEnv,
    dbBackend: config.cosmosEndpoint ? 'cosmos' : 'sqlite',
    vaultEnvKeyConfigured: isVaultUsingEnvKey(),
    databasePath: config.cosmosEndpoint ? null : getDatabasePath(),
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/ready', async (c) => {
  const dbOk = await dbStore.ping();
  const vaultEnvKeyConfigured = isVaultUsingEnvKey();
  const userId = c.get('userId');
  const mcp = await getMcpReadiness(userId);
  const vaultReady = config.isProduction ? vaultEnvKeyConfigured : true;
  const ready = dbOk && vaultReady;

  return c.json(
    {
      ready,
      service: 'shopwithus-server',
      env: config.nodeEnv,
      checks: {
        database: {
          ok: dbOk,
          backend: config.cosmosEndpoint ? 'cosmos' : 'sqlite',
        },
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

// ---- ShopWithUs Account Auth (Mobile + Password / Mobile + OTP) ----

function toPublicAuthUser(u: {
  id: string;
  mobile: string;
  fullName: string;
  authMode: 'password' | 'otp';
  mobileVerified: boolean;
  twoFactorEnabled?: boolean;
  totpEnabled?: boolean;
  createdAt: string;
  updatedAt: string;
}): AuthUser {
  return {
    id: u.id,
    mobile: u.mobile,
    fullName: u.fullName,
    authMode: u.authMode,
    mobileVerified: u.mobileVerified,
    twoFactorEnabled: Boolean(u.totpEnabled ?? u.twoFactorEnabled ?? false),
    createdAt: u.createdAt,
    updatedAt: u.updatedAt,
  };
}

app.get('/api/auth/me', async (c) => {
  const userId = c.get('userId');
  const user = await dbStore.getAppUserById(userId);
  return c.json({
    authenticated: Boolean(user),
    user: user ? toPublicAuthUser(user) : null,
  });
});

app.post('/api/auth/signup', async (c) => {
  const guestUserId = c.get('userId');
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON payload' }, 400);
  }
  const parsed = SignupInputSchema.safeParse(body);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]?.message ?? 'Validation failed';
    return c.json({ error: firstIssue, issues: parsed.error.flatten() }, 400);
  }
  const { fullName, password } = parsed.data;
  const identifier = (parsed.data.email ?? parsed.data.mobile) as string;
  const isEmail = identifier.includes('@');
  const existing = await dbStore.getAppUserByMobile(identifier);
  if (existing && existing.mobileVerified) {
    return c.json(
      {
        error: isEmail
          ? 'An account with this email address already exists. Please sign in.'
          : 'An account with this mobile number already exists. Please sign in.',
      },
      409,
    );
  }

  const passwordHash = await hashPassword(password);
  const newUser = existing
    ? ((await dbStore.updateAppUser(existing.id, {
        fullName,
        passwordHash,
        authMode: 'password',
      })) ?? existing)
    : await dbStore.createAppUser({
        id: guestUserId,
        mobile: identifier,
        fullName,
        passwordHash,
        authMode: 'password',
        mobileVerified: false,
      });
  await rotateSessionCookie(c, dbStore, newUser.id, config.isProduction);
  await logAudit(newUser.id, {
    provider: 'system',
    action: 'account.signup',
    policyDecision: 'info',
    summary: `Created ShopWithUs account for ${isEmail ? identifier : `+91${identifier}`}`,
  });
  return c.json({ authenticated: true, user: toPublicAuthUser(newUser) }, 201);
});

app.post('/api/auth/login', async (c) => {
  const guestUserId = c.get('userId');
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON payload' }, 400);
  }
  const parsed = LoginInputSchema.safeParse(body);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]?.message ?? 'Validation failed';
    return c.json({ error: firstIssue }, 400);
  }
  const { password } = parsed.data;
  const identifier = (parsed.data.email ?? parsed.data.mobile) as string;
  const isEmail = identifier.includes('@');
  const displayId = isEmail ? identifier : `+91${identifier}`;
  const user = await dbStore.getAppUserByMobile(identifier);
  if (!user) {
    return c.json(
      { error: isEmail ? 'Invalid email address or password.' : 'Invalid mobile number or password.' },
      401,
    );
  }
  if (!user.passwordHash) {
    return c.json(
      { error: 'No password is set for this account yet. Sign in with Email + OTP or use Forgot password.' },
      401,
    );
  }
  const MAX_FAILED_LOGIN_ATTEMPTS = 4;
  const LOCKOUT_DURATION_MS = 30 * 60 * 1000;

  if (user.lockedUntil) {
    const lockedUntilMs = Date.parse(user.lockedUntil);
    if (Number.isFinite(lockedUntilMs) && lockedUntilMs > Date.now()) {
      const remainingMins = Math.max(1, Math.ceil((lockedUntilMs - Date.now()) / 60_000));
      return c.json(
        {
          code: 'ACCOUNT_LOCKED',
          error: `Your account is locked for security after 4 failed attempts. Try again in ${remainingMins} minute${remainingMins === 1 ? '' : 's'} or click Forgot password.`,
          lockedUntil: user.lockedUntil,
        },
        423,
      );
    }
  }

  const ok = await verifyPassword(password, user.passwordHash);
  if (!ok) {
    const prevAttempts =
      user.lockedUntil && Date.parse(user.lockedUntil) <= Date.now()
        ? 0
        : user.failedLoginAttempts;
    const nextAttempts = prevAttempts + 1;

    if (nextAttempts >= MAX_FAILED_LOGIN_ATTEMPTS) {
      const lockedUntil = new Date(Date.now() + LOCKOUT_DURATION_MS).toISOString();
      await dbStore.updateAppUser(user.id, {
        failedLoginAttempts: nextAttempts,
        lockedUntil,
      });
      await logAudit(user.id, {
        provider: 'system',
        action: 'account.locked',
        policyDecision: 'denied',
        summary: `Locked account for 30 minutes after ${nextAttempts} failed password attempts (${displayId})`,
      });
      return c.json(
        {
          code: 'ACCOUNT_LOCKED',
          error:
            'Your account has been locked for 30 minutes after 4 failed sign-in attempts. Try again later or use Forgot password.',
          lockedUntil,
        },
        423,
      );
    }

    await dbStore.updateAppUser(user.id, {
      failedLoginAttempts: nextAttempts,
      lockedUntil: null,
    });
    const remaining = MAX_FAILED_LOGIN_ATTEMPTS - nextAttempts;
    const message =
      nextAttempts === 3
        ? 'Invalid password. Please click "Forgot password?" to reset it — after the 4th failed attempt your account will be locked for 30 minutes.'
        : `Invalid ${isEmail ? 'email address' : 'mobile number'} or password. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`;

    return c.json(
      {
        error: message,
        attemptsRemaining: remaining,
        suggestForgotPassword: nextAttempts >= 3,
      },
      401,
    );
  }

  if (user.failedLoginAttempts > 0 || user.lockedUntil) {
    await dbStore.updateAppUser(user.id, {
      failedLoginAttempts: 0,
      lockedUntil: null,
    });
  }

  if (user.totpEnabled && user.totpSecretEncrypted) {
    const pending2faToken = signPending2faToken(user.id, user.mobile);
    await logAudit(user.id, {
      provider: 'system',
      action: 'account.2fa_challenge',
      policyDecision: 'prompted',
      summary: `Prompted authenticator 2FA during sign-in (${displayId})`,
    });
    return c.json({
      authenticated: false,
      requires2fa: true,
      pending2faToken,
      mobile: identifier,
    });
  }

  await dbStore.rebindGuestLocationsToUser(guestUserId, user.id, identifier);
  await rotateSessionCookie(c, dbStore, user.id, config.isProduction);
  c.set('userId', user.id);
  await logAudit(user.id, {
    provider: 'system',
    action: 'account.login',
    policyDecision: 'info',
    summary: `Signed in with ${isEmail ? 'Email' : 'Mobile'} + Password (${displayId})`,
  });
  return c.json({ authenticated: true, user: toPublicAuthUser(user) });
});

app.post('/api/auth/otp/send', async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON payload' }, 400);
  }
  const parsed = OtpSendInputSchema.safeParse(body);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]?.message ?? 'Enter a valid 10-digit mobile number.';
    return c.json({ error: firstIssue }, 400);
  }
  const { mobile, fullName, purpose } = parsed.data;
  const existing = await dbStore.getAppUserByMobile(mobile);
  if (purpose === 'signin' && !existing) {
    return c.json({ error: 'No account found for this number. Switch to Sign Up to create one.' }, 404);
  }
  if (purpose === 'signin' && existing && existing.authMode === 'password' && existing.passwordHash) {
    return c.json(
      {
        code: 'AUTH_MODE_MISMATCH',
        error:
          'This account was registered with Mobile + Password. Please sign in with Mobile + Password, or register again using Mobile + OTP if you wish to use OTP mode.',
      },
      409,
    );
  }
  // Only block signup if the mobile number is already verified (completed first sign-in).
  if (purpose === 'signup' && existing && existing.mobileVerified) {
    return c.json({ error: 'An account with this mobile number already exists. Please sign in.' }, 409);
  }

  const tenMinAgo = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const recentCount = await dbStore.countRecentOtpChallenges(mobile, tenMinAgo);
  if (recentCount >= 3) {
    return c.json({ error: 'Too many code requests. Please wait a few minutes and try again.' }, 429);
  }

  const code = generateOtpCode();
  const codeHash = hashOtpCode(code, mobile);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 10 * 60 * 1000).toISOString();

  await dbStore.saveOtpChallenge({
    id: randomUUID(),
    mobile,
    purpose,
    fullName: fullName?.trim() || null,
    codeHash,
    attempts: 0,
    maxAttempts: 5,
    expiresAt,
    createdAt: now.toISOString(),
  });

  const dispatch = await sendSmsOtp(mobile, code);
  if (!dispatch.sent) {
    return c.json({ error: dispatch.error ?? 'Could not send verification code.' }, 502);
  }

  return c.json({
    sent: true,
    expiresInSeconds: 600,
    // devCode is only returned in non-production when no SMS gateway is configured.
    ...(dispatch.devCode ? { devCode: dispatch.devCode } : {}),
  });
});

app.post('/api/auth/email-otp/send', async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON payload' }, 400);
  }
  const parsed = z
    .object({
      email: z.string().trim().toLowerCase().email('Enter a valid email address.'),
    })
    .safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? 'Enter a valid email address.' }, 400);
  }
  const email = parsed.data.email;
  const tenMinAgo = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const recentCount = await dbStore.countRecentOtpChallenges(email, tenMinAgo);
  if (recentCount >= 3) {
    return c.json({ error: 'Too many code requests. Please wait a few minutes and try again.' }, 429);
  }

  const code = generateOtpCode();
  const codeHash = hashOtpCode(code, email);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 10 * 60 * 1000).toISOString();

  await dbStore.saveOtpChallenge({
    id: randomUUID(),
    mobile: email,
    purpose: 'signin',
    fullName: null,
    codeHash,
    attempts: 0,
    maxAttempts: 5,
    expiresAt,
    createdAt: now.toISOString(),
  });

  const dispatch = await sendEmailOtp(email, code);
  if (!dispatch.sent) {
    return c.json({ error: dispatch.error ?? 'Could not send verification email.' }, 502);
  }
  return c.json({
    sent: true,
    expiresInSeconds: 600,
    ...(dispatch.devCode ? { devCode: dispatch.devCode } : {}),
  });
});

app.post('/api/auth/email-otp/verify', async (c) => {
  const guestUserId = c.get('userId');
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON payload' }, 400);
  }
  const parsed = z
    .object({
      email: z.string().trim().toLowerCase().email('Enter a valid email address.'),
      code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit verification code.'),
      fullName: z.string().trim().max(80).optional(),
    })
    .safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input.' }, 400);
  }
  const { email, code, fullName } = parsed.data;
  const challenge = await dbStore.getLatestOtpChallenge(email);
  if (!challenge) {
    return c.json({ error: 'Code expired or not requested. Please request a new code.' }, 400);
  }
  if (Date.parse(challenge.expiresAt) < Date.now()) {
    await dbStore.consumeOtpChallenge(challenge.id);
    return c.json({ error: 'Code expired. Please request a new code.' }, 400);
  }
  if (challenge.attempts >= challenge.maxAttempts) {
    await dbStore.consumeOtpChallenge(challenge.id);
    return c.json({ error: 'Too many incorrect attempts. Please request a new code.' }, 429);
  }
  if (!verifyOtpCode(code, email, challenge.codeHash)) {
    const attempts = await dbStore.incrementOtpAttempts(challenge.id);
    const remaining = Math.max(0, challenge.maxAttempts - attempts);
    return c.json(
      {
        error:
          remaining > 0
            ? `Incorrect code. ${remaining} attempt${remaining === 1 ? '' : 's'} left.`
            : 'Too many incorrect attempts. Please request a new code.',
      },
      401,
    );
  }

  await dbStore.consumeOtpChallenge(challenge.id);

  let user = await dbStore.getAppUserByMobile(email);
  if (!user) {
    const resolvedName = fullName?.trim() || email.split('@')[0];
    user = await dbStore.createAppUser({
      id: guestUserId,
      mobile: email,
      fullName: resolvedName,
      passwordHash: null,
      authMode: 'otp',
      mobileVerified: true,
    });
  } else {
    user =
      (await dbStore.updateAppUser(user.id, {
        fullName: fullName?.trim() || user.fullName,
        mobileVerified: true,
        failedLoginAttempts: 0,
        lockedUntil: null,
      })) ?? user;
  }

  await rotateSessionCookie(c, dbStore, user.id, config.isProduction);
  c.set('userId', user.id);
  await logAudit(user.id, {
    provider: 'system',
    action: 'account.email_otp_verified',
    policyDecision: 'info',
    summary: `Verified Email OTP (${email})`,
  });
  return c.json({ verified: true, authenticated: true, email, user: toPublicAuthUser(user) });
});

app.post('/api/auth/otp/verify', async (c) => {
  const guestUserId = c.get('userId');
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON payload' }, 400);
  }
  const parsed = OtpVerifyInputSchema.safeParse(body);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]?.message ?? 'Enter a valid 6-digit code.';
    return c.json({ error: firstIssue }, 400);
  }
  const { mobile, code, fullName } = parsed.data;
  const challenge = await dbStore.getLatestOtpChallenge(mobile);
  if (!challenge) {
    return c.json({ error: 'Code expired or not requested. Please request a new code.' }, 400);
  }
  if (Date.parse(challenge.expiresAt) < Date.now()) {
    await dbStore.consumeOtpChallenge(challenge.id);
    return c.json({ error: 'Code expired. Please request a new code.' }, 400);
  }
  if (challenge.attempts >= challenge.maxAttempts) {
    await dbStore.consumeOtpChallenge(challenge.id);
    return c.json({ error: 'Too many incorrect attempts. Please request a new code.' }, 429);
  }
  if (!verifyOtpCode(code, mobile, challenge.codeHash)) {
    const attempts = await dbStore.incrementOtpAttempts(challenge.id);
    const remaining = Math.max(0, challenge.maxAttempts - attempts);
    return c.json(
      {
        error:
          remaining > 0
            ? `Incorrect code. ${remaining} attempt${remaining === 1 ? '' : 's'} left.`
            : 'Too many incorrect attempts. Please request a new code.',
      },
      401,
    );
  }

  await dbStore.consumeOtpChallenge(challenge.id);

  let user = await dbStore.getAppUserByMobile(mobile);
  if (!user) {
    const resolvedName = fullName?.trim() || challenge.fullName?.trim() || `User ${mobile.slice(-4)}`;
    user = await dbStore.createAppUser({
      id: guestUserId,
      mobile,
      fullName: resolvedName,
      passwordHash: null,
      authMode: 'otp',
      mobileVerified: true,
    });
  } else {
    user =
      (await dbStore.updateAppUser(user.id, {
        fullName: challenge.purpose === 'signup' && !user.mobileVerified && (fullName?.trim() || challenge.fullName?.trim())
          ? (fullName?.trim() || challenge.fullName?.trim())
          : user.fullName,
        authMode: challenge.purpose === 'signup' && !user.mobileVerified ? 'otp' : user.authMode,
        mobileVerified: true,
        failedLoginAttempts: 0,
        lockedUntil: null,
      })) ?? user;
    await dbStore.rebindGuestLocationsToUser(guestUserId, user.id, mobile);
  }

  await rotateSessionCookie(c, dbStore, user.id, config.isProduction);
  c.set('userId', user.id);
  await logAudit(user.id, {
    provider: 'system',
    action: 'account.otp_verified',
    policyDecision: 'info',
    summary: `Verified mobile OTP (+91${mobile})`,
  });
  return c.json({ authenticated: true, user: toPublicAuthUser(user) });
});

app.post('/api/auth/2fa/setup', async (c) => {
  const userId = c.get('userId');
  const user = await dbStore.getAppUserById(userId);
  if (!user) {
    return c.json({ error: 'Please sign in first to set up two-factor authentication.' }, 401);
  }
  if (user.authMode !== 'password') {
    return c.json(
      { error: 'Authenticator 2FA is only needed for Email + Password accounts.' },
      400,
    );
  }
  if (user.totpEnabled) {
    return c.json({ error: 'Two-factor authentication is already enabled.' }, 409);
  }

  const secret = generateTotpSecret(20);
  const encrypted = encryptSecret(secret, `${user.id}:totp`);
  await dbStore.updateAppUser(user.id, {
    totpSecretEncrypted: encrypted,
    totpEnabled: false,
  });
  const otpauthUri = buildOtpAuthUri({
    issuer: 'ShopWithUs',
    accountLabel: user.mobile.includes('@') ? user.mobile : `+91${user.mobile}`,
    secret,
  });
  return c.json({ secret, otpauthUri, issuer: 'ShopWithUs' });
});

app.post('/api/auth/2fa/enable', async (c) => {
  const userId = c.get('userId');
  const user = await dbStore.getAppUserById(userId);
  if (!user) {
    return c.json({ error: 'Please sign in first.' }, 401);
  }
  if (!user.totpSecretEncrypted) {
    return c.json({ error: 'Start 2FA setup first before entering a code.' }, 400);
  }
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON payload' }, 400);
  }
  const parsed = TwoFactorEnableInputSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid code.' }, 400);
  }
  const secret = decryptSecret(user.totpSecretEncrypted, `${user.id}:totp`);
  if (!verifyTotpCode(secret, parsed.data.code)) {
    return c.json({ error: 'Incorrect authenticator code. Please try again.' }, 401);
  }
  const recoveryCodes = generateRecoveryCodes(8);
  const recoveryHashes = recoveryCodes.map((rc) => hashRecoveryCode(rc, user.id));
  const updated = await dbStore.updateAppUser(user.id, {
    totpEnabled: true,
    backupCodesJson: JSON.stringify(recoveryHashes),
  });
  await logAudit(user.id, {
    provider: 'system',
    action: 'account.2fa_enabled',
    policyDecision: 'info',
    summary: `Enabled authenticator app 2FA (+91${user.mobile})`,
  });
  return c.json({
    enabled: true,
    recoveryCodes,
    user: updated ? toPublicAuthUser(updated) : toPublicAuthUser(user),
  });
});

app.post('/api/auth/2fa/verify', async (c) => {
  const guestUserId = c.get('userId');
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON payload' }, 400);
  }
  const parsed = TwoFactorVerifyInputSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid verification input.' }, 400);
  }
  const tokenPayload = verifyPending2faToken(parsed.data.pending2faToken);
  if (!tokenPayload) {
    return c.json({ error: 'Verification session expired. Please sign in again.' }, 401);
  }
  const user = await dbStore.getAppUserById(tokenPayload.userId);
  if (!user || !user.totpEnabled || !user.totpSecretEncrypted) {
    return c.json({ error: 'Two-factor authentication is not active for this account.' }, 400);
  }

  const code = parsed.data.code.trim();
  const secret = decryptSecret(user.totpSecretEncrypted, `${user.id}:totp`);
  let verified = false;
  let usedRecoveryCode = false;

  if (/^\d{6}$/.test(code)) {
    verified = verifyTotpCode(secret, code);
  } else if (user.backupCodesJson) {
    let hashes: string[] = [];
    try {
      hashes = JSON.parse(user.backupCodesJson) as string[];
    } catch {
      hashes = [];
    }
    const result = consumeRecoveryCode(hashes, code, user.id);
    if (result.matched) {
      verified = true;
      usedRecoveryCode = true;
      await dbStore.updateAppUser(user.id, {
        backupCodesJson: JSON.stringify(result.remainingHashes),
      });
    }
  }

  if (!verified) {
    return c.json({ error: 'Invalid authenticator or recovery code.' }, 401);
  }

  await dbStore.rebindGuestLocationsToUser(guestUserId, user.id, user.mobile);
  await rotateSessionCookie(c, dbStore, user.id, config.isProduction);
  c.set('userId', user.id);
  await logAudit(user.id, {
    provider: 'system',
    action: usedRecoveryCode ? 'account.2fa_recovery_used' : 'account.2fa_verified',
    policyDecision: 'info',
    summary: usedRecoveryCode
      ? `Signed in using a one-time 2FA recovery code (+91${user.mobile})`
      : `Verified authenticator app 2FA (+91${user.mobile})`,
  });
  return c.json({
    authenticated: true,
    usedRecoveryCode,
    user: toPublicAuthUser(user),
  });
});

app.post('/api/auth/2fa/disable', async (c) => {
  const userId = c.get('userId');
  const user = await dbStore.getAppUserById(userId);
  if (!user) {
    return c.json({ error: 'Please sign in first.' }, 401);
  }
  if (!user.totpEnabled || !user.totpSecretEncrypted) {
    return c.json({ error: 'Two-factor authentication is not enabled.' }, 400);
  }
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON payload' }, 400);
  }
  const parsed = TwoFactorDisableInputSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input.' }, 400);
  }
  const passwordOk = await verifyPassword(parsed.data.password, user.passwordHash);
  if (!passwordOk) {
    return c.json({ error: 'Current password is incorrect.' }, 401);
  }
  const secret = decryptSecret(user.totpSecretEncrypted, `${user.id}:totp`);
  if (!verifyTotpCode(secret, parsed.data.code)) {
    return c.json({ error: 'Incorrect authenticator code.' }, 401);
  }
  const updated = await dbStore.updateAppUser(user.id, {
    totpEnabled: false,
    totpSecretEncrypted: null,
    backupCodesJson: null,
  });
  await logAudit(user.id, {
    provider: 'system',
    action: 'account.2fa_disabled',
    policyDecision: 'info',
    summary: `Disabled authenticator app 2FA (+91${user.mobile})`,
  });
  return c.json({
    enabled: false,
    user: updated ? toPublicAuthUser(updated) : toPublicAuthUser(user),
  });
});

app.post('/api/auth/password/forgot', async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON payload' }, 400);
  }
  const parsed = ForgotPasswordInputSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? 'Enter a valid email address.' }, 400);
  }
  const identifier = (parsed.data.email ?? parsed.data.mobile) as string;
  const isEmail = identifier.includes('@');
  const user = await dbStore.getAppUserByMobile(identifier);
  if (!user) {
    return c.json(
      {
        error: isEmail
          ? 'No account found for this email address.'
          : 'No account found for this mobile number.',
      },
      404,
    );
  }

  const tenMinAgo = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const recentCount = await dbStore.countRecentOtpChallenges(identifier, tenMinAgo);
  if (recentCount >= 3) {
    return c.json({ error: 'Too many reset requests. Please wait a few minutes and try again.' }, 429);
  }

  const code = generateOtpCode();
  const codeHash = hashOtpCode(code, identifier);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 10 * 60 * 1000).toISOString();

  await dbStore.saveOtpChallenge({
    id: randomUUID(),
    mobile: identifier,
    purpose: 'reset',
    fullName: null,
    codeHash,
    attempts: 0,
    maxAttempts: 5,
    expiresAt,
    createdAt: now.toISOString(),
  });

  const dispatch = isEmail ? await sendEmailOtp(identifier, code) : await sendSmsOtp(identifier, code);
  if (!dispatch.sent) {
    return c.json({ error: dispatch.error ?? 'Could not send verification code.' }, 502);
  }

  return c.json({
    sent: true,
    expiresInSeconds: 600,
    ...(dispatch.devCode ? { devCode: dispatch.devCode } : {}),
  });
});

app.post('/api/auth/password/reset', async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON payload' }, 400);
  }
  const parsed = ResetPasswordInputSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid password reset input.' }, 400);
  }
  const { code, newPassword } = parsed.data;
  const identifier = (parsed.data.email ?? parsed.data.mobile) as string;
  const isEmail = identifier.includes('@');
  const user = await dbStore.getAppUserByMobile(identifier);
  if (!user) {
    return c.json(
      {
        error: isEmail
          ? 'No account found for this email address.'
          : 'No account found for this mobile number.',
      },
      404,
    );
  }
  const challenge = await dbStore.getLatestOtpChallenge(identifier);
  if (!challenge || challenge.purpose !== 'reset') {
    return c.json({ error: 'Reset code expired or not requested. Please request a new code.' }, 400);
  }
  if (Date.parse(challenge.expiresAt) < Date.now()) {
    await dbStore.consumeOtpChallenge(challenge.id);
    return c.json({ error: 'Reset code expired. Please request a new code.' }, 400);
  }
  if (challenge.attempts >= challenge.maxAttempts) {
    await dbStore.consumeOtpChallenge(challenge.id);
    return c.json({ error: 'Too many incorrect attempts. Please request a new code.' }, 429);
  }
  if (!verifyOtpCode(code, identifier, challenge.codeHash)) {
    const attempts = await dbStore.incrementOtpAttempts(challenge.id);
    const remaining = Math.max(0, challenge.maxAttempts - attempts);
    return c.json(
      {
        error:
          remaining > 0
            ? `Incorrect code. ${remaining} attempt${remaining === 1 ? '' : 's'} left.`
            : 'Too many incorrect attempts. Please request a new code.',
      },
      401,
    );
  }

  await dbStore.consumeOtpChallenge(challenge.id);
  const passwordHash = await hashPassword(newPassword);
  await dbStore.updateAppUser(user.id, {
    passwordHash,
    mobileVerified: true,
    failedLoginAttempts: 0,
    lockedUntil: null,
  });
  await logAudit(user.id, {
    provider: 'system',
    action: 'account.password_reset',
    policyDecision: 'info',
    summary: `Reset account password via verified OTP (${isEmail ? identifier : `+91${identifier}`})`,
  });
  return c.json({ ok: true });
});

app.post('/api/auth/logout', async (c) => {
  const userId = c.get('userId');
  const sessionHash = c.get('sessionHash');
  if (sessionHash) {
    await dbStore.deleteSessionByHash(sessionHash, userId).catch(() => {});
  }
  // Never delete saved addresses or account data on sign-out — only clear the session cookie.
  clearSessionCookie(c, config.isProduction);
  return c.json({ ok: true });
});

// ---- Locations ----

app.get('/api/locations', async (c) => {
  const userId = c.get('userId');
  const providerRaw = c.req.query('provider');
  const provider = providerRaw ? parseProviderParam(providerRaw) ?? undefined : undefined;
  return c.json({ locations: await dbStore.listLocations(userId, provider) });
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
  const userId = c.get('userId');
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
  const location = await dbStore.createLocation(userId, parsed.data);
  const zeptoAdapter = getStoreAdapter('zepto');
  const zeptoSync = location.isDefault && zeptoAdapter ? await zeptoAdapter.syncLocationPreference(userId) : null;
  await logAudit(userId, {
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
  const userId = c.get('userId');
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
  const location = await dbStore.updateLocation(userId, id, parsed.data);
  if (!location) {
    return c.json({ error: 'Location not found' }, 404);
  }
  const zeptoAdapter = getStoreAdapter('zepto');
  zeptoAdapter?.clearCatalogCache(userId);
  const zeptoSync = location.isDefault && zeptoAdapter ? await zeptoAdapter.syncLocationPreference(userId) : null;
  await logAudit(userId, {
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
  const userId = c.get('userId');
  const id = c.req.param('id');
  const providerRaw = c.req.query('provider');
  const provider = providerRaw ? parseProviderParam(providerRaw) ?? undefined : undefined;
  const location = await dbStore.setDefaultLocation(userId, id, provider);
  if (!location) {
    return c.json({ error: 'Location not found' }, 404);
  }
  const targetProvider: ProviderId = location.provider ?? 'zepto';
  const adapter = getStoreAdapter(targetProvider);
  const zeptoSync = adapter ? await adapter.syncLocationPreference(userId) : null;
  await logAudit(userId, {
    provider: targetProvider,
    action: 'location.default_changed',
    policyDecision: 'info',
    summary: `Switched active ${PROVIDER_META[targetProvider].name} delivery location to "${location.label}" (${location.pincode})`,
    details: {
      id: location.id,
      provider: targetProvider,
      area: location.area,
      pincode: location.pincode,
      zeptoSyncStatus: zeptoSync?.status ?? null,
    },
  });
  return c.json({ location, zeptoSync });
});

app.delete('/api/locations/:id', async (c) => {
  const userId = c.get('userId');
  const id = c.req.param('id');
  const deleted = await dbStore.deleteLocation(userId, id);
  if (!deleted) {
    return c.json({ error: 'Location not found' }, 404);
  }
  const zeptoAdapter = getStoreAdapter('zepto');
  zeptoAdapter?.clearCatalogCache(userId);
  const zeptoSync = zeptoAdapter ? await zeptoAdapter.syncLocationPreference(userId) : null;
  await logAudit(userId, {
    provider: 'system',
    action: 'location.deleted',
    policyDecision: 'info',
    summary: `Deleted saved delivery location (${id})`,
    details: { id, zeptoSyncStatus: zeptoSync?.status ?? null },
  });
  return c.json({ deleted: true, zeptoSync });
});

app.delete('/api/locations', async (c) => {
  const userId = c.get('userId');
  const removed = await dbStore.clearAllLocations(userId);
  const zeptoAdapter = getStoreAdapter('zepto');
  zeptoAdapter?.clearCatalogCache(userId);
  const zeptoSync = zeptoAdapter ? await zeptoAdapter.syncLocationPreference(userId) : null;
  await logAudit(userId, {
    provider: 'system',
    action: 'location.cleared_all',
    policyDecision: 'info',
    summary: `Cleared ${removed} saved delivery location${removed === 1 ? '' : 's'}.`,
    details: { removed, zeptoSyncStatus: zeptoSync?.status ?? null },
  });
  return c.json({ cleared: removed, zeptoSync });
});

// ---- Catalog ----

app.get('/api/catalog', async (c) => {
  const userId = c.get('userId');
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
    const policy = await checkPolicy(userId, valid, 'read', {
      action: `${valid}.catalog.read`,
      details: { q, category, sort },
    });
    if (!policy.allowed) {
      return c.json({ error: policy.reason, decision: policy.decision }, policy.statusCode);
    }
    provider = valid;
    allowedProviders = [valid];
  } else {
    for (const id of PROVIDER_ORDER) {
      const conn = await dbStore.getProviderConnection(userId, id);
      if (conn.readPermission === 'allow') {
        allowedProviders.push(id);
      }
    }
    if (allowedProviders.length === 0) {
      await logAudit(userId, {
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

  const activeProvider: ProviderId = provider && provider !== 'blinkit' ? provider : 'zepto';
  const conn = await dbStore.getProviderConnection(userId, activeProvider);
  const adapter = getStoreAdapter(activeProvider);
  const wantsLive =
    Boolean(adapter) &&
    conn.status === 'connected' &&
    conn.hasStoredCredentials &&
    allowedProviders.includes(activeProvider);

  if (wantsLive && adapter) {
    try {
      const live = await adapter.searchCatalog(userId, { q, category, page });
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
          priceSource: 'live',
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
      const rawErr =
        err instanceof Error ? err.message : 'Unable to reach live store MCP catalog.';
      const zeptoError = /<!doctype\s+html|<html[\s>]/i.test(rawErr)
        ? `${PROVIDER_META[activeProvider].name} returned an HTML error page (access denied or unavailable). Showing catalog items instead.`
        : rawErr.replace(/\s+/g, ' ').trim().slice(0, 240);
      await logAudit(userId, {
        provider: activeProvider,
        action: `${activeProvider}.catalog.live_failed`,
        policyDecision: 'info',
        summary: `Live ${PROVIDER_META[activeProvider].name} MCP search failed: ${zeptoError}`,
      });
      // Degrade gracefully to near-real / reference guest catalog on upstream error.
      const defaultLoc =
        (await dbStore.getDefaultLocation(userId, activeProvider)) ??
        (await dbStore.getDefaultLocation(userId));
      const snapshots = defaultLoc?.pincode
        ? await dbStore.listPublicPriceSnapshots(activeProvider, defaultLoc.pincode)
        : [];
      const fallback = buildGuestCatalog({ provider: activeProvider, snapshots, q, category, page });
      return c.json({
        groups: fallback.groups,
        categories: fallback.categories,
        total: fallback.groups.length,
        providers: PROVIDER_ORDER.map((id) => PROVIDER_META[id]),
        meta: {
          zeptoLive: false,
          priceSource: fallback.priceSource,
          zeptoError,
          page: fallback.page,
          hasMore: fallback.hasMore,
          categoryCounts: fallback.categoryCounts,
          partialFailures: 1,
          zeptoAddressLabel: defaultLoc?.label ?? null,
          zeptoPostalCode: defaultLoc?.pincode ?? null,
        },
      });
    }
  }

  // Guest mode: serve near-real pincode snapshots (or reference catalog) with "Sign in to see the current price" cue.
  const defaultLoc =
    (await dbStore.getDefaultLocation(userId, activeProvider)) ??
    (await dbStore.getDefaultLocation(userId));
  const snapshots = defaultLoc?.pincode
    ? await dbStore.listPublicPriceSnapshots(activeProvider, defaultLoc.pincode)
    : [];
  const guest = buildGuestCatalog({ provider: activeProvider, snapshots, q, category, page });
  const sortedGuest = [...guest.groups];
  switch (sort) {
    case 'lowest_price':
      sortedGuest.sort((a, b) => a.bestOffer.sellingPrice - b.bestOffer.sellingPrice);
      break;
    case 'unit_price':
      sortedGuest.sort((a, b) => a.unitPriceBest.price - b.unitPriceBest.price);
      break;
    case 'fastest_eta':
      sortedGuest.sort((a, b) => a.bestOffer.etaMinutes - b.bestOffer.etaMinutes);
      break;
    case 'discount':
      sortedGuest.sort((a, b) => b.bestOffer.discountPct - a.bestOffer.discountPct);
      break;
    default:
      break;
  }

  return c.json({
    groups: sortedGuest,
    categories: guest.categories,
    total: sortedGuest.length,
    providers: PROVIDER_ORDER.map((id) => PROVIDER_META[id]),
    meta: {
      zeptoLive: false,
      priceSource: guest.priceSource,
      zeptoError: null,
      page: guest.page,
      hasMore: guest.hasMore,
      categoryCounts: guest.categoryCounts,
      zeptoAddressLabel: defaultLoc?.label ?? null,
      zeptoPostalCode: defaultLoc?.pincode ?? null,
    },
  });
});

app.get('/api/catalog/:groupId', async (c) => {
  const userId = c.get('userId');
  const groupId = c.req.param('groupId');
  const skuId = groupId.startsWith('zepto-') ? groupId.slice('zepto-'.length) : groupId;
  let offer = getCachedLiveOffer(userId, 'zepto', skuId);
  if (!offer) {
    const defaultLoc = await dbStore.getDefaultLocation(userId);
    const snapshots = defaultLoc?.pincode
      ? await dbStore.listPublicPriceSnapshots('zepto', defaultLoc.pincode)
      : [];
    offer = findGuestCatalogOffer('zepto', snapshots, skuId);
  }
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

app.get('/api/cart', async (c) => {
  const userId = c.get('userId');
  return c.json(await buildCartResponse(userId));
});

app.put('/api/cart/items', async (c) => {
  const userId = c.get('userId');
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
  const existingDraft = (await dbStore.listDraftCartItems(userId, provider)).find(
    (entry) => entry.externalSkuId === externalSkuId,
  );
  let resolvedOffer = getCachedLiveOffer(userId, provider, externalSkuId);
  if (!resolvedOffer) {
    const defaultLoc = await dbStore.getDefaultLocation(userId);
    const snapshots = defaultLoc?.pincode
      ? await dbStore.listPublicPriceSnapshots(provider, defaultLoc.pincode)
      : [];
    resolvedOffer = findGuestCatalogOffer(provider, snapshots, externalSkuId);
  }

  if (!resolvedOffer && !existingDraft) {
    return c.json({ error: `SKU "${externalSkuId}" not found in ${provider} catalog` }, 404);
  }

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

  const item = await dbStore.upsertDraftCartItem(userId, {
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
    await logAudit(userId, {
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

  const cart = await buildCartResponse(userId);
  const group = cart.groups.find((g) => g.provider === provider)!;

  return c.json({
    item,
    group,
    clamped: clampResult.capped,
    reason: clampResult.reason,
  });
});

app.delete('/api/cart/:provider', async (c) => {
  const userId = c.get('userId');
  const provider = parseProviderParam(c.req.param('provider'));
  if (!provider) {
    return c.json({ error: 'Invalid provider' }, 400);
  }
  const removed = await dbStore.clearDraftCart(userId, provider);
  await logAudit(userId, {
    provider,
    action: `${provider}.draft_cart.cleared`,
    policyDecision: 'info',
    summary: `Cleared ${removed} draft cart item${removed === 1 ? '' : 's'} for ${PROVIDER_META[provider].name}.`,
  });
  return c.json({ cleared: removed, cart: await buildCartResponse(userId) });
});

// ---- Remote Cart & Sync Engine (with SSE) ----

app.get('/api/cart/remote/:provider', async (c) => {
  const userId = c.get('userId');
  const provider = parseProviderParam(c.req.param('provider'));
  if (!provider) {
    return c.json({ error: 'Invalid provider' }, 400);
  }
  const policy = await checkPolicy(userId, provider, 'read', { action: `${provider}.remote_cart.read` });
  if (!policy.allowed) {
    return c.json({ error: policy.reason, decision: policy.decision }, policy.statusCode);
  }
  const remoteCart = await dbStore.getRemoteCartSnapshot(userId, provider);
  return c.json({ provider, remoteCart });
});

app.post('/api/cart/sync/:provider', async (c) => {
  const userId = c.get('userId');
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

  const policy = await checkPolicy(userId, provider, 'cart_write', {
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

  const job = await startCartSyncJob(userId, provider, true, parsed.data.note);
  return c.json({ jobId: job.id, job }, 202);
});

app.get('/api/cart/sync/:jobId', async (c) => {
  const userId = c.get('userId');
  const jobId = c.req.param('jobId');
  const job = await dbStore.getSyncJob(userId, jobId);
  if (!job) {
    return c.json({ error: 'Sync job not found' }, 404);
  }
  return c.json({ job });
});

app.get('/api/cart/sync/:jobId/stream', async (c) => {
  const userId = c.get('userId');
  const jobId = c.req.param('jobId');
  const existing = await dbStore.getSyncJob(userId, jobId);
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

    const unsubscribe = await subscribeJob(userId, jobId, (evt) => {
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

function buildRedirectWithParams(
  baseUrl: string,
  returnTo: string | null | undefined,
  extra: Record<string, string>,
): string {
  const safePath = sanitizeReturnToPath(returnTo);
  const url = new URL(safePath, baseUrl);
  for (const [k, v] of Object.entries(extra)) {
    url.searchParams.set(k, v);
  }
  return url.toString();
}

app.get('/api/connections', async (c) => {
  const userId = c.get('userId');
  const rawConnections = await dbStore.listProviderConnections(userId);
  const connections = await Promise.all(
    rawConnections.map(async (conn) => {
      const adapter = getStoreAdapter(conn.provider);
      const tokenMeta = adapter ? await adapter.getTokenMeta(userId) : { hasRefreshToken: false };
      return {
        ...conn,
        ...tokenMeta,
      };
    }),
  );
  return c.json({
    connections,
    vaultEnvKeyConfigured: isVaultUsingEnvKey(),
  });
});

app.patch('/api/connections/:provider/permissions', async (c) => {
  const userId = c.get('userId');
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

  const connection = await dbStore.updateProviderPermissions(userId, provider, parsed.data);
  await logAudit(userId, {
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
  const userId = c.get('userId');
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

  const encrypted = encryptSecret(
    JSON.stringify({
      type: 'api_key',
      key: parsed.data.apiKey,
      storedAt: new Date().toISOString(),
    }),
    `${userId}:${provider}`,
  );
  const masked = maskSecret(parsed.data.apiKey);
  const accountLabel = parsed.data.accountLabel?.trim() || `API Key (${masked})`;
  const connection = await dbStore.storeProviderEncryptedCredentials(
    userId,
    provider,
    encrypted,
    accountLabel,
    null,
  );

  await logAudit(userId, {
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
    returnTo: z.string().max(512).optional(),
  })
  .optional();

async function handleOAuthStartRoute(c: Context<AuthEnv>) {
  const userId = c.get('userId');
  const provider = parseProviderParam(c.req.param('provider'));
  if (!provider) {
    return c.json({ error: 'Invalid provider' }, 400);
  }
  const adapter = getStoreAdapter(provider);
  if (!adapter) {
    return c.json({ error: `${PROVIDER_META[provider].name} does not support OAuth sign-in.` }, 400);
  }

  let mobileNumber: string | undefined;
  let returnTo: string | undefined;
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
    if (parsed.data?.returnTo) {
      returnTo = sanitizeReturnToPath(parsed.data.returnTo);
    }
  }

  const result = await adapter.startOAuth(userId, { mobileNumber, returnTo });
  let callbackMode: 'auto' | 'manual' = 'manual';
  let callbackNote: string | null = null;

  if (result.mode === 'ready' && result.redirectUri) {
    const frontendBase = config.isProduction
      ? config.publicBaseOrigin
      : (config.corsOrigins[0] ?? 'http://localhost:5173');
    let parsedRedirectPort: number | null = null;
    try {
      const u = new URL(result.redirectUri);
      parsedRedirectPort = u.port ? Number.parseInt(u.port, 10) : (u.protocol === 'http:' ? 80 : 443);
    } catch {
      parsedRedirectPort = null;
    }

    // Only arm an ephemeral loopback server when the redirect URI uses a separate port (e.g. Zepto port 80),
    // never when it already targets this Hono server's own port (e.g. Instamart on port 3001).
    if (parsedRedirectPort && parsedRedirectPort !== config.port) {
      const loopback = await armOAuthLoopbackListener({
        provider,
        redirectUri: result.redirectUri,
        frontendBaseUrl: frontendBase,
        onCallback: async ({ code, state, error, errorDescription }) => {
          if (error) {
            const msg = errorDescription ?? 'Authorization denied by provider.';
            await logAudit(userId, {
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
          const cbResult = await adapter.handleOAuthCallback(userId, code, state);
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
            redirectUrl: buildRedirectWithParams(frontendBase, cbResult.returnTo, {
              connected: provider,
            }),
          };
        },
      });
      callbackMode = loopback.callbackMode;
      callbackNote = loopback.note;
    } else if (parsedRedirectPort === config.port) {
      callbackMode = 'auto';
      callbackNote = null;
    }
  }

  const statusCode =
    result.mode === 'ready' || result.mode === 'setup_required'
      ? 200
      : result.mode === 'unsupported'
        ? 400
        : 502;
  return c.json({ ...result, callbackMode, callbackNote }, statusCode);
}

app.post('/api/connections/:provider/auth/start', handleOAuthStartRoute);
app.post('/api/stores/:provider/auth/start', handleOAuthStartRoute);

async function handleOAuthCallbackRoute(c: Context<AuthEnv>) {
  const userId = c.get('userId');
  const provider = parseProviderParam(c.req.param('provider'));
  const acceptsHtml = (c.req.header('accept') ?? '').includes('text/html');
  const frontendBase = config.isProduction
    ? config.publicBaseOrigin
    : (config.corsOrigins[0] ?? 'http://localhost:5173');

  if (!provider) {
    return c.json({ error: 'Invalid provider' }, 400);
  }
  const adapter = getStoreAdapter(provider);
  if (!adapter) {
    return c.json({ error: 'Provider does not support OAuth callback.' }, 400);
  }

  const oauthError = c.req.query('error');
  if (oauthError) {
    const errorDescription = c.req.query('error_description') ?? 'Authorization denied by provider.';
    await logAudit(userId, {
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

  const result = await adapter.handleOAuthCallback(userId, code, state);
  if (!result.ok) {
    if (acceptsHtml) {
      return c.redirect(
        `${frontendBase}/?tab=shop&oauthError=${encodeURIComponent(result.error ?? 'OAuth callback failed')}`,
      );
    }
    return c.json({ ok: false, error: result.error }, result.statusCode);
  }

  // Rotate browser session cookie on OAuth login to prevent session fixation.
  await rotateSessionCookie(c, dbStore, userId, config.isProduction);

  if (acceptsHtml) {
    return c.redirect(
      buildRedirectWithParams(frontendBase, result.returnTo, { connected: provider }),
    );
  }

  return c.json({
    ok: true,
    connection: result.connection,
    tokenType: result.tokenType,
    scope: result.scope,
    expiresAt: result.expiresAt,
    returnTo: result.returnTo ?? null,
  });
}

app.get('/api/connections/:provider/auth/callback', handleOAuthCallbackRoute);
app.get('/api/stores/:provider/auth/callback', handleOAuthCallbackRoute);

const ManualCallbackSchema = z.object({
  callbackUrl: z.string().min(4).max(2048),
  mobileNumber: z.string().max(24).optional(),
});

async function handleManualCallbackRoute(c: Context<AuthEnv>) {
  const userId = c.get('userId');
  const provider = parseProviderParam(c.req.param('provider'));
  if (!provider) {
    return c.json({ error: 'Invalid provider' }, 400);
  }
  const adapter = getStoreAdapter(provider);
  if (!adapter) {
    return c.json({ error: 'Provider does not support OAuth callback.' }, 400);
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

  const result = await adapter.handleOAuthCallback(
    userId,
    code,
    state,
    mobileNumber ? { mobileNumber } : undefined,
  );
  if (!result.ok) {
    return c.json({ ok: false, error: result.error }, result.statusCode);
  }

  await rotateSessionCookie(c, dbStore, userId, config.isProduction);

  return c.json({
    ok: true,
    connection: result.connection,
    tokenType: result.tokenType,
    scope: result.scope,
    expiresAt: result.expiresAt,
    returnTo: result.returnTo ?? null,
  });
}

app.post('/api/connections/:provider/auth/manual-callback', handleManualCallbackRoute);
app.post('/api/stores/:provider/auth/manual-callback', handleManualCallbackRoute);

async function handleDisconnectRoute(c: Context<AuthEnv>) {
  const userId = c.get('userId');
  const provider = parseProviderParam(c.req.param('provider'));
  if (!provider) {
    return c.json({ error: 'Invalid provider' }, 400);
  }
  const adapter = getStoreAdapter(provider);
  const remoteRevoke = adapter
    ? await adapter.revokeRemote(userId)
    : { attempted: false, revoked: false, detail: 'No remote OAuth session.' };
  if (adapter) {
    await adapter.closeUserSession(userId);
  }
  const connection = await dbStore.revokeProviderCredentials(userId, provider, 'disconnected');

  await logAudit(userId, {
    provider,
    action: `${provider}.credentials.revoked`,
    policyDecision: 'info',
    summary: `Revoked stored credentials for ${connection.meta.name} (status: ${connection.status}).`,
    details: { remoteRevoke },
  });

  return c.json({ connection, remoteRevoke });
}

app.delete('/api/connections/:provider', handleDisconnectRoute);
app.delete('/api/stores/:provider/connection', handleDisconnectRoute);

// ---- Privacy Data Deletion (User-Scoped) ----

app.post('/api/privacy/delete-all', async (c) => {
  const userId = c.get('userId');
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

  for (const p of PROVIDER_ORDER) {
    const adapter = getStoreAdapter(p);
    if (adapter) {
      await adapter.revokeRemote(userId).catch(() => {});
      await adapter.closeUserSession(userId).catch(() => {});
    }
  }

  const wiped = await dbStore.wipeAllUserData(userId);
  clearSessionCookie(c, config.isProduction);

  return c.json({
    ok: true,
    message: 'Your locations, draft carts, remote snapshots, sync jobs, OAuth tokens, and audit logs have been wiped.',
    wiped,
    timestamp: new Date().toISOString(),
  });
});

// ---- Store Live MCP Checkout (Unified + Zepto Routes, HITL-Gated) ----

async function handlePaymentMethodsRoute(
  c: Context<AuthEnv>,
  forcedProvider?: ProviderId,
) {
  const userId = c.get('userId');
  const provider = forcedProvider ?? parseProviderParam(c.req.param('provider'));
  if (!provider) return c.json({ error: 'Invalid provider' }, 400);
  const adapter = getStoreAdapter(provider);
  if (!adapter) return c.json({ error: `${PROVIDER_META[provider].name} does not support live checkout.` }, 400);

  const policy = await checkPolicy(userId, provider, 'read', {
    action: `${provider}.checkout.payment_methods`,
  });
  if (!policy.allowed) {
    return c.json({ error: policy.reason, decision: policy.decision }, policy.statusCode);
  }
  try {
    const result = await adapter.getPaymentMethods(userId);
    return c.json(result);
  } catch (err) {
    if (err instanceof ReauthRequiredError) {
      return c.json({ error: err.message, code: err.code }, 401);
    }
    const message = err instanceof Error ? err.message : `Unable to fetch ${PROVIDER_META[provider].name} payment methods.`;
    return c.json({ error: message }, 502);
  }
}

app.get('/api/zepto/payment-methods', (c) => handlePaymentMethodsRoute(c, 'zepto'));
app.get('/api/stores/:provider/payment-methods', (c) => handlePaymentMethodsRoute(c));

async function handleCheckoutConfirmRoute(
  c: Context<AuthEnv>,
  forcedProvider?: ProviderId,
) {
  const userId = c.get('userId');
  const provider = forcedProvider ?? parseProviderParam(c.req.param('provider'));
  if (!provider) return c.json({ error: 'Invalid provider' }, 400);
  const adapter = getStoreAdapter(provider);
  if (!adapter) return c.json({ error: `${PROVIDER_META[provider].name} does not support live checkout.` }, 400);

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

  const policy = await checkPolicy(userId, provider, 'order_place', {
    action: `${provider}.checkout.order_place`,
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
    const result = await adapter.placeOrder(userId, {
      paymentMethod: parsed.data.paymentMethod,
      userAddressId: parsed.data.userAddressId,
    });
    let cartReset = false;
    if (result.ok && result.paymentMethod === 'COD') {
      const removedItems = await dbStore.clearDraftCart(userId, provider);
      await dbStore.clearRemoteCartSnapshot(userId, provider);
      cartReset = true;
      await logAudit(userId, {
        provider,
        action: `${provider}.cart.reset_after_order`,
        policyDecision: 'info',
        summary: `Cleared ${removedItems} draft cart item${removedItems === 1 ? '' : 's'} and remote snapshot after COD order placement.`,
        details: { orderId: result.orderId },
      });
    }
    await logAudit(userId, {
      provider,
      action: result.ok ? `${provider}.checkout.order_placed` : `${provider}.checkout.order_failed`,
      policyDecision: result.ok ? 'allowed' : 'denied',
      summary: result.ok
        ? `Real ${PROVIDER_META[provider].name} order placed (${result.paymentMethod}${result.orderId ? `, order ${result.orderId}` : ''}, ₹${parsed.data.confirmedTotal}).`
        : `${PROVIDER_META[provider].name} order confirmation failed: ${result.message.slice(0, 140)}`,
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
    const message = err instanceof Error ? err.message : `Unable to place ${PROVIDER_META[provider].name} order.`;
    return c.json({ ok: false, error: message }, 502);
  }
}

app.post('/api/zepto/checkout/confirm', (c) => handleCheckoutConfirmRoute(c, 'zepto'));
app.post('/api/stores/:provider/checkout/confirm', (c) => handleCheckoutConfirmRoute(c));

async function handlePaymentStatusRoute(
  c: Context<AuthEnv>,
  forcedProvider?: ProviderId,
) {
  const userId = c.get('userId');
  const provider = forcedProvider ?? parseProviderParam(c.req.param('provider'));
  if (!provider) return c.json({ error: 'Invalid provider' }, 400);
  const adapter = getStoreAdapter(provider);
  if (!adapter) return c.json({ error: `${PROVIDER_META[provider].name} does not support live checkout.` }, 400);

  const orderId = (c.req.param('orderId') ?? '').trim();
  if (!orderId || orderId.length > 128) {
    return c.json({ error: 'Invalid orderId' }, 400);
  }
  const policy = await checkPolicy(userId, provider, 'read', {
    action: `${provider}.checkout.payment_status`,
    details: { orderId },
  });
  if (!policy.allowed) {
    return c.json({ error: policy.reason, decision: policy.decision }, policy.statusCode);
  }
  try {
    const status = await adapter.checkPaymentStatus(userId, orderId);
    let cartReset = false;
    if (status.paid) {
      const removedItems = await dbStore.clearDraftCart(userId, provider);
      await dbStore.clearRemoteCartSnapshot(userId, provider);
      cartReset = true;
      await logAudit(userId, {
        provider,
        action: `${provider}.cart.reset_after_payment`,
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
    const message = err instanceof Error ? err.message : `Unable to check ${PROVIDER_META[provider].name} payment status.`;
    return c.json({ error: message }, 502);
  }
}

app.get('/api/zepto/orders/:orderId/payment-status', (c) => handlePaymentStatusRoute(c, 'zepto'));
app.get('/api/stores/:provider/orders/:orderId/payment-status', (c) => handlePaymentStatusRoute(c));

// ---- Audit Logs ----

app.get('/api/audit-logs', async (c) => {
  const userId = c.get('userId');
  const limitRaw = c.req.query('limit');
  const limit = limitRaw ? Number.parseInt(limitRaw, 10) : 50;
  const logs = await dbStore.listAuditLogs(userId, Number.isFinite(limit) ? limit : 50);
  return c.json({ logs });
});

// ---- Optional Single-Container Static SPA Serving ----

if (config.serveStatic) {
  const webDistAbs = join(__dirname, '..', '..', 'web', 'dist');
  if (existsSync(webDistAbs)) {
    const relativeRoot = relative(process.cwd(), webDistAbs) || '.';
    app.use('/assets/*', async (c, next) => {
      await next();
      if (c.res.status === 200) {
        c.header('Cache-Control', 'public, max-age=31536000, immutable');
      }
    });
    app.use('/*', serveStatic({ root: relativeRoot }));
    app.get('*', async (c, next) => {
      if (c.req.path.startsWith('/api/')) {
        return next();
      }
      c.header('Cache-Control', 'no-cache');
      return serveStatic({ root: relativeRoot, path: 'index.html' })(c, next);
    });
    console.log(`[ShopWithUs server] Serving static SPA from ${webDistAbs}`);
  } else {
    console.warn(`[ShopWithUs server] SERVE_STATIC=true but ${webDistAbs} does not exist.`);
  }
}

// ---- Start Server & Graceful Shutdown ----

const shouldListen = !config.isTest && process.env.QUICKSYNC_NO_LISTEN !== 'true';
let httpServer: ReturnType<typeof serve> | null = null;

if (shouldListen) {
  void dbStore
    .init()
    .then(() => {
      httpServer = serve(
        {
          fetch: app.fetch,
          port: config.port,
        },
        (info) => {
          console.log(`[ShopWithUs server] listening on http://localhost:${info.port} (${config.nodeEnv})`);
          console.log(
            `[ShopWithUs server] DB backend: ${config.cosmosEndpoint ? 'Azure Cosmos DB' : `SQLite (${getDatabasePath()})`}`,
          );
        },
      );
    })
    .catch((err) => {
      console.error('[ShopWithUs server] Failed to initialize database:', err);
      process.exit(1);
    });
}

let shuttingDown = false;
function gracefulShutdown(signal: NodeJS.Signals): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[ShopWithUs server] Received ${signal}, shutting down cleanly...`);

  const forceExit = setTimeout(() => {
    console.error('[ShopWithUs server] Forced shutdown after timeout.');
    void dbStore.close().finally(() => process.exit(1));
  }, 8_000);
  forceExit.unref();

  const finishShutdown = () => {
    clearTimeout(forceExit);
    void Promise.all([closeAllMcpSessions(), closeOAuthLoopbackListener()])
      .then(() => dbStore.close())
      .finally(() => {
        console.log('[ShopWithUs server] HTTP server, MCP sessions, loopback listener, and DB closed cleanly.');
        process.exit(0);
      });
  };

  if (httpServer) {
    httpServer.close(finishShutdown);
  } else {
    finishShutdown();
  }
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
