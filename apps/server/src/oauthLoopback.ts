import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { ProviderId } from '@quicksync/shared';

export interface LoopbackCallbackParams {
  provider: ProviderId;
  code: string | null;
  state: string | null;
  error: string | null;
  errorDescription: string | null;
}

export interface LoopbackCallbackOutcome {
  ok: boolean;
  redirectUrl: string;
}

export interface ArmLoopbackOptions {
  provider: ProviderId;
  redirectUri: string;
  frontendBaseUrl: string;
  ttlMs?: number;
  onCallback: (params: LoopbackCallbackParams) => Promise<LoopbackCallbackOutcome>;
}

export interface ArmLoopbackResult {
  active: boolean;
  callbackMode: 'auto' | 'manual';
  listeningHosts: string[];
  note: string | null;
}

const DEFAULT_TTL_MS = 10 * 60 * 1000;
const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

let activeServers: Server[] = [];
let activeTimer: ReturnType<typeof setTimeout> | null = null;
let activeCallbackPath = '/callback';

function parseLoopbackTarget(redirectUri: string): { port: number; path: string } | null {
  try {
    const parsed = new URL(redirectUri);
    if (parsed.protocol !== 'http:') return null;
    if (!LOOPBACK_HOSTNAMES.has(parsed.hostname.toLowerCase())) return null;
    const port = parsed.port ? Number.parseInt(parsed.port, 10) : 80;
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    return { port, path: parsed.pathname || '/callback' };
  } catch {
    return null;
  }
}

function sendRedirect(res: ServerResponse, location: string): void {
  res.writeHead(302, {
    Location: location,
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end();
}

function sendText(res: ServerResponse, status: number, text: string): void {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(text);
}

function tryListen(server: Server, port: number, host: string): Promise<{ ok: boolean; errorCode?: string }> {
  return new Promise((resolve) => {
    const onError = (err: NodeJS.ErrnoException) => {
      server.removeListener('listening', onListening);
      resolve({ ok: false, errorCode: err.code });
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve({ ok: true });
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen({ port, host, exclusive: true });
  });
}

export async function closeOAuthLoopbackListener(): Promise<void> {
  if (activeTimer) {
    clearTimeout(activeTimer);
    activeTimer = null;
  }
  const toClose = activeServers;
  activeServers = [];
  await Promise.all(
    toClose.map(
      (srv) =>
        new Promise<void>((resolve) => {
          srv.close(() => resolve());
          // Close idle keep-alive sockets so shutdown never stalls
          if (typeof srv.closeAllConnections === 'function') {
            srv.closeAllConnections();
          }
        }),
    ),
  );
}

/**
 * Arms an ephemeral RFC 8252 loopback HTTP listener strictly while an OAuth flow is active.
 * Listens on 127.0.0.1 and (best-effort) ::1 because browsers on Windows often resolve
 * `localhost` to IPv6 ::1 first. Auto-closes once a callback is handled or the TTL expires.
 */
export async function armOAuthLoopbackListener(
  options: ArmLoopbackOptions,
): Promise<ArmLoopbackResult> {
  const target = parseLoopbackTarget(options.redirectUri);
  if (!target) {
    return {
      active: false,
      callbackMode: 'manual',
      listeningHosts: [],
      note: 'Redirect URI is not a local HTTP loopback URL; using manual callback paste.',
    };
  }

  await closeOAuthLoopbackListener();
  activeCallbackPath = target.path;

  let handled = false;
  const handleRequest = (req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== 'GET') {
      sendText(res, 405, 'Method Not Allowed');
      return;
    }

    const reqUrl = new URL(req.url ?? '/', `http://localhost:${target.port}`);
    if (reqUrl.pathname !== activeCallbackPath) {
      sendText(res, 404, 'Not Found');
      return;
    }

    if (handled) {
      sendRedirect(res, `${options.frontendBaseUrl}/?tab=shop`);
      return;
    }
    handled = true;

    const code = reqUrl.searchParams.get('code')?.trim() || null;
    const state = reqUrl.searchParams.get('state')?.trim() || null;
    const error = reqUrl.searchParams.get('error')?.trim() || null;
    const errorDescription = reqUrl.searchParams.get('error_description')?.trim() || null;

    void options
      .onCallback({
        provider: options.provider,
        code,
        state,
        error,
        errorDescription,
      })
      .then((outcome) => {
        sendRedirect(res, outcome.redirectUrl);
      })
      .catch(() => {
        sendRedirect(
          res,
          `${options.frontendBaseUrl}/?tab=login&oauthError=${encodeURIComponent(
            'Could not complete OAuth callback. Please try signing in again.',
          )}`,
        );
      })
      .finally(() => {
        // Defer close slightly so the 302 redirect flushes cleanly to the browser.
        setTimeout(() => {
          void closeOAuthLoopbackListener();
        }, 400).unref();
      });
  };

  const listeningHosts: string[] = [];
  const errors: string[] = [];

  for (const host of ['127.0.0.1', '::1']) {
    const srv = createServer(handleRequest);
    const result = await tryListen(srv, target.port, host);
    if (result.ok) {
      activeServers.push(srv);
      listeningHosts.push(host);
    } else {
      srv.close();
      if (result.errorCode) errors.push(`${host}:${result.errorCode}`);
    }
  }

  if (listeningHosts.length === 0) {
    return {
      active: false,
      callbackMode: 'manual',
      listeningHosts: [],
      note: `Could not bind local callback port ${target.port} (${errors.join(', ') || 'unavailable'}). Use manual URL paste fallback.`,
    };
  }

  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  activeTimer = setTimeout(() => {
    void closeOAuthLoopbackListener();
  }, ttlMs);
  activeTimer.unref();

  return {
    active: true,
    callbackMode: 'auto',
    listeningHosts,
    note: null,
  };
}

export function isOAuthLoopbackActive(): boolean {
  return activeServers.length > 0;
}
