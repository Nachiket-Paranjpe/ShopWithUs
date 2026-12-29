import { randomUUID } from 'node:crypto';
import type { Context, MiddlewareHandler } from 'hono';

const REDACTED = '[REDACTED]';
const SENSITIVE_KEY_PATTERN =
  /^(authorization|cookie|set-cookie|x-api-key|api[_-]?key|token|access[_-]?token|refresh[_-]?token|code[_-]?verifier|client[_-]?secret|password|secret)$/i;

/**
 * Recursively redacts sensitive keys before structured logging.
 */
export function redactSensitive(value: unknown, depth = 0): unknown {
  if (depth > 5 || value === null || value === undefined) return value;
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((item) => redactSensitive(item, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_PATTERN.test(k)) {
      out[k] = REDACTED;
    } else {
      out[k] = redactSensitive(v, depth + 1);
    }
  }
  return out;
}

function getClientIp(c: Context): string {
  const forwarded = c.req.header('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  const realIp = c.req.header('x-real-ip')?.trim();
  if (realIp) return realIp;
  return '127.0.0.1';
}

function isHttpsRequest(c: Context, forceProd: boolean): boolean {
  if (forceProd) return true;
  const proto = c.req.header('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  if (proto === 'https') return true;
  return c.req.url.startsWith('https://');
}

export interface RateLimiterOptions {
  maxRequests: number;
  windowMs: number;
  skipPaths?: Set<string>;
}

/**
 * Per-IP sliding-window rate limiter returning 429 with Retry-After.
 */
export function createRateLimiter(options: RateLimiterOptions): MiddlewareHandler {
  const { maxRequests, windowMs, skipPaths = new Set(['/api/health', '/api/ready']) } = options;
  const buckets = new Map<string, number[]>();
  let lastCleanup = Date.now();

  function cleanupStaleBuckets(now: number): void {
    // Run periodic cleanup at most once per window to avoid unbounded memory growth.
    if (now - lastCleanup < windowMs) return;
    lastCleanup = now;
    const cutoff = now - windowMs;
    for (const [ip, timestamps] of buckets.entries()) {
      const fresh = timestamps.filter((ts) => ts > cutoff);
      if (fresh.length === 0) {
        buckets.delete(ip);
      } else {
        buckets.set(ip, fresh);
      }
    }
  }

  return async (c, next) => {
    const path = c.req.path;
    if (
      skipPaths.has(path) ||
      path.startsWith('/api/locations/ola-proxy/') ||
      c.req.method === 'OPTIONS'
    ) {
      await next();
      return;
    }

    const now = Date.now();
    cleanupStaleBuckets(now);

    const userId = (c as unknown as { get?: (k: string) => unknown }).get?.('userId');
    const rateKey =
      typeof userId === 'string' && userId ? `user:${userId}` : `ip:${getClientIp(c)}`;
    const cutoff = now - windowMs;
    const existing = buckets.get(rateKey) ?? [];
    const active = existing.filter((ts) => ts > cutoff);

    if (active.length >= maxRequests) {
      const oldest = active[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      c.header('Retry-After', String(retryAfterSec));
      c.header('X-RateLimit-Limit', String(maxRequests));
      c.header('X-RateLimit-Remaining', '0');
      return c.json(
        {
          error: 'Too many requests. Please slow down and try again.',
          retryAfterSeconds: retryAfterSec,
        },
        429,
      );
    }

    active.push(now);
    buckets.set(rateKey, active);

    c.header('X-RateLimit-Limit', String(maxRequests));
    c.header('X-RateLimit-Remaining', String(Math.max(0, maxRequests - active.length)));

    await next();
  };
}

/**
 * Applies hardened HTTP security headers including HSTS (prod/HTTPS) and CSP.
 */
export function createSecurityHeaders(options: { isProduction: boolean }): MiddlewareHandler {
  const csp = [
    "default-src 'self'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "form-action 'self'",
    "script-src 'self' 'unsafe-inline' https://sdk.mappls.com https://apis.mappls.com",
    "style-src 'self' 'unsafe-inline' https://sdk.mappls.com https://*.mappls.com https://fonts.googleapis.com",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data: https://fonts.gstatic.com https://*.mappls.com",
    "worker-src 'self' blob:",
    "connect-src 'self' https://*.mappls.com https://*.mapmyindia.com",
  ].join('; ');

  return async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(self), payment=()');
    c.header('Content-Security-Policy', csp);
    c.header('Cross-Origin-Opener-Policy', 'same-origin');
    if (isHttpsRequest(c, options.isProduction)) {
      c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
  };
}

/**
 * Structured JSON request logger that redacts sensitive headers/tokens.
 */
export function createRequestLogger(options: { isTest?: boolean } = {}): MiddlewareHandler {
  return async (c, next) => {
    const requestId = c.req.header('x-request-id')?.trim() || randomUUID().slice(0, 12);
    const start = performance.now();
    c.header('X-Request-Id', requestId);

    await next();

    if (options.isTest) return;

    const durationMs = Math.round((performance.now() - start) * 100) / 100;
    const rawHeaders: Record<string, string> = {};
    for (const key of ['authorization', 'cookie', 'x-api-key', 'origin', 'user-agent']) {
      const value = c.req.header(key);
      if (value !== undefined) rawHeaders[key] = value;
    }

    // Never log raw query parameter values for OAuth callbacks (code/state/token).
    const logPath = c.req.path;
    const entry = {
      level: c.res.status >= 500 ? 'error' : c.res.status >= 400 ? 'warn' : 'info',
      ts: new Date().toISOString(),
      requestId,
      method: c.req.method,
      path: logPath,
      status: c.res.status,
      durationMs,
      ip: getClientIp(c),
      headers: redactSensitive(rawHeaders),
    };

    const line = JSON.stringify(entry);
    if (c.res.status >= 500) {
      console.error(line);
    } else {
      console.log(line);
    }
  };
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Lightweight CSRF protection verifying Origin on mutating requests when present.
 */
export function createOriginGuard(options: {
  allowedOrigins: string[];
  publicBaseOrigin: string;
}): MiddlewareHandler {
  const allowed = new Set([...options.allowedOrigins, options.publicBaseOrigin]);

  return async (c, next) => {
    if (!MUTATING_METHODS.has(c.req.method)) {
      await next();
      return;
    }

    const originHeader = c.req.header('origin');
    if (!originHeader) {
      // Non-browser / same-origin CLI clients may omit Origin; pass through cleanly.
      await next();
      return;
    }

    let requestOrigin: string | null = null;
    try {
      requestOrigin = new URL(c.req.url).origin;
    } catch {
      requestOrigin = null;
    }

    if (allowed.has(originHeader) || (requestOrigin !== null && originHeader === requestOrigin)) {
      await next();
      return;
    }

    return c.json({ error: 'Origin not allowed (CSRF check failed).' }, 403);
  };
}
