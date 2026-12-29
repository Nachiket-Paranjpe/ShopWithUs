import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';

export const SESSION_COOKIE_NAME = 'swu_sid';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const SESSION_REFRESH_AGE_MS = 24 * 60 * 60 * 1000; // 24 hours

export interface AppSessionRecord {
  sessionIdHash: string;
  userId: string;
  createdAt: string;
  expiresAt: string;
  lastSeenAt: string;
}

export interface SessionStore {
  getSessionByHash(sessionIdHash: string): Promise<AppSessionRecord | null>;
  createGuestUserAndSession(
    userId: string,
    sessionIdHash: string,
    expiresAt: string,
  ): Promise<AppSessionRecord>;
  createSessionForUser(
    userId: string,
    sessionIdHash: string,
    expiresAt: string,
  ): Promise<AppSessionRecord>;
  touchSession(sessionIdHash: string, userId: string, expiresAt: string): Promise<void>;
  deleteSessionByHash(sessionIdHash: string, userId: string): Promise<void>;
}

export type AuthEnv = {
  Variables: {
    userId: string;
    sessionHash: string;
  };
};

export function hashSessionToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

function generateRawSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

function isSecureCookieRequest(c: Context, isProduction: boolean): boolean {
  if (isProduction) return true;
  const proto = c.req.header('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  if (proto === 'https') return true;
  return c.req.url.startsWith('https://');
}

function writeSessionCookie(c: Context, rawToken: string, isProduction: boolean): void {
  setCookie(c, SESSION_COOKIE_NAME, rawToken, {
    httpOnly: true,
    secure: isSecureCookieRequest(c, isProduction),
    sameSite: 'Lax',
    path: '/',
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });
}

export function clearSessionCookie(c: Context, isProduction: boolean): void {
  deleteCookie(c, SESSION_COOKIE_NAME, {
    httpOnly: true,
    secure: isSecureCookieRequest(c, isProduction),
    sameSite: 'Lax',
    path: '/',
  });
}

/**
 * Rotates the caller's session cookie (e.g., right after OAuth login) to prevent session fixation.
 */
export async function rotateSessionCookie(
  c: Context<AuthEnv>,
  store: SessionStore,
  userId: string,
  isProduction: boolean,
): Promise<string> {
  const oldHash = c.get('sessionHash');
  if (oldHash) {
    await store.deleteSessionByHash(oldHash, userId).catch(() => {});
  }
  const rawToken = generateRawSessionToken();
  const newHash = hashSessionToken(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
  await store.createSessionForUser(userId, newHash, expiresAt);
  c.set('sessionHash', newHash);
  writeSessionCookie(c, rawToken, isProduction);
  return newHash;
}

/**
 * Resolves the opaque `swu_sid` HttpOnly cookie into an isolated `userId`,
 * auto-provisioning an anonymous guest user on first visit.
 */
export function createAuthSessionMiddleware(
  store: SessionStore,
  options: { isProduction: boolean },
): MiddlewareHandler<AuthEnv> {
  return async (c, next) => {
    const rawCookie = getCookie(c, SESSION_COOKIE_NAME)?.trim();
    const now = Date.now();

    if (rawCookie && rawCookie.length >= 32) {
      const tokenHash = hashSessionToken(rawCookie);
      const existing = await store.getSessionByHash(tokenHash);
      if (existing && new Date(existing.expiresAt).getTime() > now) {
        c.set('userId', existing.userId);
        c.set('sessionHash', existing.sessionIdHash);

        // Sliding window renewal if session hasn't been touched recently.
        const lastSeenMs = new Date(existing.lastSeenAt).getTime();
        if (Number.isFinite(lastSeenMs) && now - lastSeenMs > SESSION_REFRESH_AGE_MS) {
          const nextExpiry = new Date(now + SESSION_TTL_MS).toISOString();
          await store.touchSession(existing.sessionIdHash, existing.userId, nextExpiry);
          writeSessionCookie(c, rawCookie, options.isProduction);
        }

        await next();
        return;
      }
    }

    // First visit or expired/unknown cookie: create isolated guest user + session.
    const userId = randomUUID();
    const rawToken = generateRawSessionToken();
    const sessionIdHash = hashSessionToken(rawToken);
    const expiresAt = new Date(now + SESSION_TTL_MS).toISOString();

    await store.createGuestUserAndSession(userId, sessionIdHash, expiresAt);
    c.set('userId', userId);
    c.set('sessionHash', sessionIdHash);
    writeSessionCookie(c, rawToken, options.isProduction);

    await next();
  };
}
