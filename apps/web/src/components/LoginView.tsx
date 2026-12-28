import { useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ExternalLink,
  Loader2,
  LogOut,
  Phone,
  RefreshCw,
  ShieldCheck,
  Zap,
} from 'lucide-react';
import type { ProviderConnection, ProviderId } from '@quicksync/shared';
import { formatRelativeTime } from '../lib/theme';

interface OAuthStartResponse {
  mode: 'ready' | 'setup_required' | 'discovery_unavailable' | 'unsupported' | 'error';
  provider: ProviderId;
  mcpEndpoint?: string | null;
  redirectUri?: string;
  authorizationUrl?: string | null;
  mobileMasked?: string | null;
  callbackMode?: 'auto' | 'manual';
  callbackNote?: string | null;
  instructions?: string | string[];
  error?: string;
}

interface LoginViewProps {
  connection: ProviderConnection | null;
  isLoading: boolean;
  onBackToShop: () => void;
  onStartOAuth: (mobileNumber: string) => Promise<OAuthStartResponse>;
  onCompleteManualOAuth: (callbackUrl: string, mobileNumber: string) => Promise<void>;
  onCheckConnected?: () => Promise<void>;
  onLogout: () => Promise<void>;
}

function formatExpiry(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

function isValidIndianMobile(digits: string): boolean {
  return /^[6-9]\d{9}$/.test(digits);
}

export function LoginView({
  connection,
  isLoading,
  onBackToShop,
  onStartOAuth,
  onCompleteManualOAuth,
  onCheckConnected,
  onLogout,
}: LoginViewProps) {
  const isConnected = connection?.status === 'connected';
  const isExpired = connection?.status === 'expired';
  const [showReconnectForm, setShowReconnectForm] = useState(false);

  const [mobileDigits, setMobileDigits] = useState('');
  const [mobileError, setMobileError] = useState<string | null>(null);
  const [startingOAuth, setStartingOAuth] = useState(false);
  const [oauthState, setOauthState] = useState<OAuthStartResponse | null>(null);
  const [showManualFallback, setShowManualFallback] = useState(false);

  const [callbackUrl, setCallbackUrl] = useState('');
  const [callbackError, setCallbackError] = useState<string | null>(null);
  const [completing, setCompleting] = useState(false);

  const [confirmLogout, setConfirmLogout] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  const showLoginForm = !isConnected || showReconnectForm;
  const isWaitingAutoCallback = oauthState?.mode === 'ready' && oauthState.callbackMode === 'auto';

  // When using the ephemeral loopback listener, also detect completion in the original tab.
  useEffect(() => {
    if (!isWaitingAutoCallback || !onCheckConnected) return;
    let cancelled = false;
    const startedAt = Date.now();
    const maxWaitMs = 3 * 60 * 1000;

    const check = () => {
      if (cancelled || Date.now() - startedAt > maxWaitMs) return;
      void onCheckConnected();
    };

    const interval = window.setInterval(check, 3000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') check();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [isWaitingAutoCallback, onCheckConnected]);

  // Clear waiting state if background tab polling detects a fresh connection.
  useEffect(() => {
    if (isConnected && isWaitingAutoCallback) {
      setOauthState(null);
      setShowReconnectForm(false);
      setShowManualFallback(false);
    }
  }, [isConnected, isWaitingAutoCallback]);

  const handleMobileChange = (value: string) => {
    const cleaned = value.replace(/\D/g, '').slice(0, 10);
    setMobileDigits(cleaned);
    if (mobileError) setMobileError(null);
  };

  const handleStartSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setMobileError(null);
    setCallbackError(null);

    if (!isValidIndianMobile(mobileDigits)) {
      setMobileError('Enter a valid 10-digit Indian mobile number (starting with 6–9).');
      return;
    }

    try {
      setStartingOAuth(true);
      const res = await onStartOAuth(mobileDigits);
      setOauthState(res);
      setShowManualFallback(res.callbackMode !== 'auto');
      if (res.mode === 'ready' && res.authorizationUrl) {
        window.open(res.authorizationUrl, '_blank', 'noopener,noreferrer');
      }
    } catch (err) {
      setMobileError(
        err instanceof Error ? err.message : 'Could not start Zepto OAuth sign-in.',
      );
    } finally {
      setStartingOAuth(false);
    }
  };

  const handleCompleteSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setCallbackError(null);
    const trimmed = callbackUrl.trim();
    if (!trimmed.includes('code=') || !trimmed.includes('state=')) {
      setCallbackError(
        'Paste the full redirected URL containing both code= and state= parameters.',
      );
      return;
    }

    try {
      setCompleting(true);
      await onCompleteManualOAuth(trimmed, mobileDigits);
      setCallbackUrl('');
      setOauthState(null);
      setShowReconnectForm(false);
    } catch (err) {
      setCallbackError(
        err instanceof Error ? err.message : 'Failed to complete Zepto sign-in.',
      );
    } finally {
      setCompleting(false);
    }
  };

  const handleLogoutConfirm = async () => {
    try {
      setLoggingOut(true);
      await onLogout();
      setConfirmLogout(false);
      setShowReconnectForm(false);
      setOauthState(null);
      setCallbackUrl('');
      setMobileDigits('');
    } finally {
      setLoggingOut(false);
    }
  };

  const expiryText = formatExpiry(connection?.expiresAt);

  return (
    <div className="mx-auto max-w-[520px] space-y-4 px-3 py-4 sm:px-4">
      <button
        type="button"
        onClick={onBackToShop}
        className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl px-2 text-xs font-bold text-[#4B0C80] transition hover:bg-[#EFE7F8]"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        Back to Shop
      </button>

      {/* Hero Header Card */}
      <div
        style={{
          background: 'linear-gradient(135deg, #2E0052 0%, #4B0C80 58%, #6D1BB5 100%)',
        }}
        className="overflow-hidden rounded-[18px] p-5 text-white shadow-[0_8px_24px_rgba(46,0,82,0.2)]"
      >
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-white/15 shadow-inner">
            <Zap className="h-6 w-6 fill-current" aria-hidden="true" />
          </div>
          <div>
            <h1 className="font-display text-[20px] font-extrabold leading-tight tracking-tight">
              {isConnected && !showReconnectForm ? 'Your Zepto Account' : 'Sign in to ShopWithUs'}
            </h1>
            <p className="mt-0.5 text-xs font-medium text-white/80">
              {isConnected && !showReconnectForm
                ? 'Synced with Zepto MCP via OAuth 2.1'
                : 'Login with your mobile number & Zepto OAuth OTP'}
            </p>
          </div>
        </div>
      </div>

      {isLoading && !connection ? (
        <div className="skeleton-shimmer h-56 rounded-[18px]" />
      ) : (
        <>
          {/* Connected Account Summary */}
          {isConnected && connection && !showReconnectForm && (
            <section
              aria-label="Connected account"
              className="space-y-4 rounded-[18px] border border-[#E5DDF0] bg-white p-5 shadow-[0_2px_10px_rgba(16,24,40,0.04)]"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <span className="flex h-10 w-10 items-center justify-center rounded-full bg-emerald-50 text-emerald-700">
                    <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <div>
                    <div className="text-[11px] font-bold uppercase tracking-wide text-emerald-700">
                      Connected
                    </div>
                    <div className="font-display text-[16px] font-extrabold text-[#1C1026]">
                      {connection.accountLabel || 'Zepto OAuth Account'}
                    </div>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5 rounded-xl border border-[#EFE9F6] bg-[#FAF7FD] p-3 text-xs">
                <div>
                  <div className="text-[10.5px] font-semibold text-[#6E6378]">
                    {connection.hasRefreshToken ? 'Access token refreshes' : 'Session expires'}
                  </div>
                  <div className="mt-0.5 font-bold text-[#1C1026]">{expiryText ?? 'Active'}</div>
                </div>
                <div>
                  <div className="text-[10.5px] font-semibold text-[#6E6378]">Last updated</div>
                  <div className="mt-0.5 font-bold text-[#1C1026]">
                    {formatRelativeTime(connection.updatedAt)}
                  </div>
                </div>
              </div>

              {connection.hasRefreshToken && (
                <div className="flex items-center gap-2 rounded-xl border border-purple-200 bg-purple-50/70 px-3 py-2 text-[11.5px] font-semibold text-[#4B0C80]">
                  <RefreshCw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  Auto-refresh enabled — your session stays active until Zepto revokes or expires it.
                </div>
              )}

              <div className="flex items-start gap-2 rounded-xl bg-emerald-50/70 px-3 py-2.5 text-[11.5px] leading-snug text-emerald-900">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />
                <span>
                  Your Zepto OAuth token is encrypted server-side with <code>AES-256-GCM</code> and
                  never exposed to the browser.
                </span>
              </div>

              <div className="space-y-2.5 pt-1">
                <button
                  type="button"
                  onClick={onBackToShop}
                  className="min-h-[46px] w-full rounded-xl bg-[#4B0C80] px-4 text-sm font-extrabold text-white transition hover:bg-[#3A0864]"
                >
                  Continue Shopping
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setShowReconnectForm(true);
                    setOauthState(null);
                    setCallbackUrl('');
                    setCallbackError(null);
                    setMobileError(null);
                  }}
                  className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-[#D8CCE8] bg-white px-4 text-xs font-extrabold text-[#4B0C80] transition hover:bg-[#F7F1FC]"
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  Switch Account / Reconnect with OTP
                </button>

                {confirmLogout ? (
                  <div className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3">
                    <span className="flex-1 text-xs font-semibold text-rose-900">
                      Sign out and revoke Zepto session?
                    </span>
                    <button
                      type="button"
                      disabled={loggingOut}
                      onClick={() => void handleLogoutConfirm()}
                      className="min-h-[44px] rounded-xl bg-rose-600 px-3.5 text-xs font-extrabold text-white disabled:opacity-60"
                    >
                      {loggingOut ? 'Signing out…' : 'Confirm'}
                    </button>
                    <button
                      type="button"
                      disabled={loggingOut}
                      onClick={() => setConfirmLogout(false)}
                      className="min-h-[44px] rounded-xl border border-[#D4D9DF] bg-white px-3 text-xs font-bold text-[#4B5563]"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmLogout(true)}
                    className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-rose-200 bg-rose-50/70 px-4 text-xs font-bold text-rose-800 transition hover:bg-rose-100"
                  >
                    <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                    Log out
                  </button>
                )}
              </div>
            </section>
          )}

          {/* Mobile Number + Zepto OAuth Form */}
          {showLoginForm && (
            <section
              aria-label="Mobile login with Zepto OAuth"
              className="space-y-4 rounded-[18px] border border-[#E5DDF0] bg-white p-5 shadow-[0_2px_10px_rgba(16,24,40,0.04)]"
            >
              {isExpired && !isConnected && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs leading-snug text-amber-950"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
                  <div>
                    <div className="font-extrabold">Your Zepto session expired</div>
                    <p className="mt-0.5 text-amber-900/90">
                      Sign in again with OTP to continue browsing live prices and syncing your cart
                      {connection?.accountLabel && connection.accountLabel !== 'Session expired'
                        ? ` (${connection.accountLabel})`
                        : ''}
                      .
                    </p>
                  </div>
                </div>
              )}

              {isConnected && (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-[#EFE9F6] bg-[#FAF7FD] px-3 py-2 text-xs">
                  <span className="font-medium text-[#5A4F66]">
                    Currently signed in as <strong>{connection?.accountLabel}</strong>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setShowReconnectForm(false);
                      setOauthState(null);
                    }}
                    className="shrink-0 font-bold text-[#4B0C80] hover:underline"
                  >
                    Cancel
                  </button>
                </div>
              )}

              {/* Step 1: Enter Mobile Number */}
              <form onSubmit={(e) => void handleStartSubmit(e)} className="space-y-3">
                <div>
                  <label
                    htmlFor="login-mobile-number"
                    className="flex items-center gap-1.5 text-xs font-extrabold text-[#1C1026]"
                  >
                    <Phone className="h-3.5 w-3.5 text-[#F9105E]" aria-hidden="true" />
                    Step 1: Enter your Indian mobile number
                  </label>
                  <p className="mt-1 text-[11.5px] leading-snug text-[#605668]">
                    Synced with your Zepto account via OAuth 2.1 (PKCE).
                  </p>
                </div>

                <div className="flex items-stretch overflow-hidden rounded-xl border border-[#D8CCE8] bg-white focus-within:border-[#4B0C80] focus-within:ring-2 focus-within:ring-[#4B0C80]/20">
                  <span className="flex items-center border-r border-[#EAE3F2] bg-[#FAF7FD] px-3.5 text-sm font-extrabold text-[#4B0C80]">
                    +91
                  </span>
                  <input
                    id="login-mobile-number"
                    type="tel"
                    inputMode="numeric"
                    autoComplete="tel-national"
                    maxLength={10}
                    value={mobileDigits}
                    onChange={(e) => handleMobileChange(e.target.value)}
                    placeholder="9876543210"
                    className="min-h-[48px] w-full px-3.5 text-[15px] font-bold tracking-wider text-[#1C1026] placeholder:font-medium placeholder:tracking-normal placeholder:text-[#9CA3AF] focus:outline-none"
                  />
                </div>

                {mobileError && (
                  <p role="alert" className="text-xs font-semibold text-rose-700">
                    {mobileError}
                  </p>
                )}

                <button
                  type="submit"
                  disabled={startingOAuth}
                  className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-[#F9105E] px-4 text-sm font-extrabold text-white shadow-sm transition hover:brightness-95 active:scale-[0.99] disabled:opacity-60"
                >
                  <ExternalLink className="h-4 w-4" aria-hidden="true" />
                  {startingOAuth ? 'Starting Zepto OAuth…' : 'Continue with Zepto OTP'}
                </button>

                <p className="rounded-xl border border-[#EFE9F6] bg-[#FAF7FD] px-3 py-2 text-[11px] leading-relaxed text-[#5A4F66]">
                  <strong>How Zepto OTP works:</strong> OTP verification happens securely on{' '}
                  <code>auth.zepto.co.in</code> (opened in a new tab). Zepto may ask you to confirm
                  your mobile number again on their sign-in screen.
                </p>
              </form>

              {/* OAuth Start Feedback / Non-ready Errors */}
              {oauthState && oauthState.mode !== 'ready' && (
                <div
                  role="alert"
                  className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-snug text-amber-950"
                >
                  <div className="font-bold">Could not open Zepto OAuth</div>
                  {oauthState.error && <p className="mt-1 text-rose-800">{oauthState.error}</p>}
                  {oauthState.instructions &&
                    (Array.isArray(oauthState.instructions) ? (
                      <ul className="mt-1 list-disc space-y-1 pl-4">
                        {oauthState.instructions.map((line, i) => (
                          <li key={i}>{line}</li>
                        ))}
                      </ul>
                    ) : (
                      <p className="mt-1">{oauthState.instructions}</p>
                    ))}
                </div>
              )}

              {/* Step 2: Automatic Loopback Wait OR Manual URL Paste Fallback */}
              {oauthState?.mode === 'ready' && (
                <div className="space-y-3 rounded-xl border border-pink-200 bg-pink-50/70 p-3.5">
                  {oauthState.callbackMode === 'auto' ? (
                    <div className="space-y-2.5">
                      <div className="flex items-start gap-2.5">
                        <Loader2
                          className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-[#F9105E]"
                          aria-hidden="true"
                        />
                        <div>
                          <div className="text-xs font-extrabold text-[#1C1026]">
                            Waiting for Zepto OTP sign-in…
                          </div>
                          <p className="mt-0.5 text-[11px] leading-snug text-[#5A4F66]">
                            Finish verifying your OTP on <code>auth.zepto.co.in</code>. You will be
                            redirected straight back to ShopWithUs automatically — no copying needed.
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {oauthState.authorizationUrl && (
                          <a
                            href={oauthState.authorizationUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-pink-300 bg-white px-3 text-xs font-bold text-[#F9105E] transition hover:bg-pink-50"
                          >
                            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                            Re-open Zepto OTP Login
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setOauthState(null);
                            setCallbackUrl('');
                            setCallbackError(null);
                            setShowManualFallback(false);
                          }}
                          className="min-h-[40px] rounded-lg border border-[#D4D9DF] bg-white px-3 text-xs font-bold text-[#4B5563]"
                        >
                          Cancel
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={() => setShowManualFallback((prev) => !prev)}
                        aria-expanded={showManualFallback}
                        className="inline-flex items-center gap-1 text-[11px] font-bold text-[#4B0C80] hover:underline"
                      >
                        <ChevronDown
                          className={`h-3.5 w-3.5 transition-transform ${showManualFallback ? 'rotate-180' : ''}`}
                          aria-hidden="true"
                        />
                        Having trouble redirecting? Paste URL manually
                      </button>
                    </div>
                  ) : oauthState.callbackNote ? (
                    <p className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] leading-snug text-amber-900">
                      {oauthState.callbackNote}
                    </p>
                  ) : null}

                  {(oauthState.callbackMode !== 'auto' || showManualFallback) && (
                    <form onSubmit={(e) => void handleCompleteSubmit(e)} className="space-y-3 pt-1">
                      <div>
                        <label
                          htmlFor="login-oauth-callback"
                          className="block text-xs font-extrabold text-[#1C1026]"
                        >
                          {oauthState.callbackMode === 'auto'
                            ? 'Manual fallback: Paste redirected URL'
                            : 'Step 2: Paste redirected URL after OTP login'}
                        </label>
                        <p className="mt-1 text-[11px] leading-snug text-[#5A4F66]">
                          After verifying your OTP on Zepto, copy the full redirected URL{' '}
                          <code className="font-mono">
                            http://localhost/callback?code=...&amp;state=...
                          </code>{' '}
                          from your browser address bar and paste it here.
                        </p>
                      </div>

                      {oauthState.callbackMode !== 'auto' && oauthState.authorizationUrl && (
                        <a
                          href={oauthState.authorizationUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-pink-300 bg-white px-3 text-xs font-bold text-[#F9105E] transition hover:bg-pink-50"
                        >
                          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                          Re-open Zepto OTP Login Tab
                        </a>
                      )}

                      <input
                        id="login-oauth-callback"
                        type="text"
                        value={callbackUrl}
                        onChange={(e) => {
                          setCallbackUrl(e.target.value);
                          if (callbackError) setCallbackError(null);
                        }}
                        placeholder="http://localhost/callback?code=...&state=..."
                        autoComplete="off"
                        className="min-h-[46px] w-full rounded-xl border border-pink-200 bg-white px-3 font-mono text-[11.5px] text-[#1C1026] focus:border-[#F9105E] focus:outline-none focus:ring-2 focus:ring-[#F9105E]/20"
                      />

                      {callbackError && (
                        <p role="alert" className="text-xs font-semibold text-rose-700">
                          {callbackError}
                        </p>
                      )}

                      <div className="flex gap-2">
                        <button
                          type="submit"
                          disabled={completing}
                          className="min-h-[46px] flex-1 rounded-xl bg-[#4B0C80] px-4 text-xs font-extrabold text-white transition hover:bg-[#3A0864] disabled:opacity-60"
                        >
                          {completing ? 'Verifying & Connecting…' : 'Verify & Connect'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setOauthState(null);
                            setCallbackUrl('');
                            setCallbackError(null);
                            setShowManualFallback(false);
                          }}
                          className="min-h-[46px] rounded-xl border border-[#D4D9DF] bg-white px-3.5 text-xs font-bold text-[#4B5563]"
                        >
                          Restart
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              )}

              <div className="flex items-start gap-2 pt-1 text-[11px] leading-snug text-[#605668]">
                <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-700" aria-hidden="true" />
                <span>
                  ShopWithUs stores only a masked mobile label and encrypts your Zepto OAuth token
                  server-side (<code>AES-256-GCM</code>).
                </span>
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
