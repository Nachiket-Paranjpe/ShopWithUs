import { useState, type FormEvent } from 'react';
import { Check, Copy, ExternalLink, Loader2, LogOut, ShieldCheck, ShieldOff, X } from 'lucide-react';
import { AUTH_REGEX, type AuthUser } from '@quicksync/shared';
import { api } from '../api';

interface AccountSecurityModalProps {
  isOpen: boolean;
  user: AuthUser;
  onClose: () => void;
  onUserUpdated: (user: AuthUser) => void;
  onSignOut: () => Promise<void>;
}

export function AccountSecurityModal({
  isOpen,
  user,
  onClose,
  onUserUpdated,
  onSignOut,
}: AccountSecurityModalProps) {
  const [setupData, setSetupData] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [verifyCode, setVerifyCode] = useState('');
  const [disablePassword, setDisablePassword] = useState('');
  const [disableCode, setDisableCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const isPasswordAccount = user.authMode === 'password';

  async function handleStart2fa() {
    setError(null);
    setBusy(true);
    try {
      const data = await api.setup2fa();
      setSetupData({ secret: data.secret, otpauthUri: data.otpauthUri });
      setVerifyCode('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start 2FA setup.');
    } finally {
      setBusy(false);
    }
  }

  async function handleEnable2fa(e: FormEvent) {
    e.preventDefault();
    if (!AUTH_REGEX.otpCode.test(verifyCode.trim())) {
      setError('Enter the 6-digit code from your authenticator app.');
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const res = await api.enable2fa(verifyCode.trim());
      setRecoveryCodes(res.recoveryCodes);
      setSetupData(null);
      setVerifyCode('');
      onUserUpdated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not verify authenticator code.');
    } finally {
      setBusy(false);
    }
  }

  async function handleDisable2fa(e: FormEvent) {
    e.preventDefault();
    if (!disablePassword) {
      setError('Current password is required.');
      return;
    }
    if (!AUTH_REGEX.otpCode.test(disableCode.trim())) {
      setError('Enter the 6-digit code from your authenticator app.');
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const res = await api.disable2fa(disablePassword, disableCode.trim());
      setDisablePassword('');
      setDisableCode('');
      setRecoveryCodes(null);
      onUserUpdated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not disable 2FA.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCopySecret() {
    if (!setupData) return;
    try {
      await navigator.clipboard.writeText(setupData.secret);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Ignore clipboard failures.
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-0 backdrop-blur-[2px] sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="account-modal-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl"
      >
        <div
          className="flex items-center justify-between px-5 py-4 text-white"
          style={{ background: 'linear-gradient(135deg,#0F172A 0%,#0F766E 100%)' }}
        >
          <div>
            <h2 id="account-modal-title" className="text-base font-extrabold leading-tight">
              {user.fullName}
            </h2>
            <p className="text-xs text-white/80">
              {user.mobile.includes('@') ? user.mobile : `+91 ${user.mobile}`} ·{' '}
              {isPasswordAccount ? 'Email + Password' : 'Email + OTP'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close account modal"
            className="flex h-9 w-9 items-center justify-center rounded-full bg-white/15 text-white hover:bg-white/25"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[75vh] space-y-4 overflow-y-auto p-5">
          {error && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700">
              {error}
            </div>
          )}

          {recoveryCodes && (
            <div className="rounded-xl border border-teal-200 bg-teal-50 p-3.5">
              <div className="text-xs font-extrabold text-teal-900">
                Save these one-time recovery codes
              </div>
              <p className="mt-1 text-[11px] text-teal-800">
                Store them safely — each code works once if you lose access to your authenticator app.
              </p>
              <div className="mt-2.5 grid grid-cols-2 gap-1.5 font-mono text-xs font-bold text-slate-900">
                {recoveryCodes.map((code) => (
                  <div key={code} className="rounded-lg border border-teal-200 bg-white px-2.5 py-1.5 text-center">
                    {code}
                  </div>
                ))}
              </div>
            </div>
          )}

          {isPasswordAccount ? (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  {user.twoFactorEnabled ? (
                    <ShieldCheck className="h-5 w-5 text-emerald-600" />
                  ) : (
                    <ShieldOff className="h-5 w-5 text-slate-500" />
                  )}
                  <div>
                    <div className="text-xs font-extrabold text-slate-900">
                      Two-Factor Authentication (2FA)
                    </div>
                    <div className="text-[11px] text-slate-600">
                      {user.twoFactorEnabled ? 'Enabled via authenticator app' : 'Not enabled yet'}
                    </div>
                  </div>
                </div>
                {!user.twoFactorEnabled && !setupData && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleStart2fa()}
                    className="rounded-lg px-3 py-1.5 text-xs font-bold text-white transition hover:opacity-95 disabled:opacity-60"
                    style={{ background: 'linear-gradient(135deg,#0F766E 0%,#0D9488 100%)' }}
                  >
                    {busy ? 'Loading…' : 'Enable'}
                  </button>
                )}
              </div>

              {setupData && (
                <form onSubmit={handleEnable2fa} className="mt-3.5 space-y-3 border-t border-slate-200 pt-3.5">
                  <div className="text-[11px] text-slate-700">
                    Add this key to Google Authenticator, Microsoft Authenticator, or Authy:
                  </div>
                  <div className="flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2">
                    <code className="flex-1 truncate text-xs font-bold tracking-wider text-slate-900">
                      {setupData.secret}
                    </code>
                    <button
                      type="button"
                      onClick={() => void handleCopySecret()}
                      className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-200"
                    >
                      {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                      {copied ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                  <a
                    href={setupData.otpauthUri}
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-teal-300 bg-teal-50 px-3 py-2 text-xs font-bold text-teal-800 hover:bg-teal-100 sm:hidden"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Open Authenticator App
                  </a>
                  <input
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    placeholder="Enter 6-digit code to confirm"
                    value={verifyCode}
                    onChange={(e) => setVerifyCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    className="min-h-[44px] w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-center text-sm font-extrabold tracking-[0.25em] outline-none focus:border-teal-700"
                  />
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setSetupData(null);
                        setVerifyCode('');
                        setError(null);
                      }}
                      className="flex-1 rounded-lg border border-slate-300 bg-white py-2 text-xs font-bold text-slate-700"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={busy}
                      className="flex flex-1 items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-bold text-white disabled:opacity-60"
                      style={{ background: 'linear-gradient(135deg,#0F766E 0%,#0D9488 100%)' }}
                    >
                      {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      Confirm &amp; Enable
                    </button>
                  </div>
                </form>
              )}

              {user.twoFactorEnabled && (
                <form onSubmit={handleDisable2fa} className="mt-3.5 space-y-2.5 border-t border-slate-200 pt-3.5">
                  <div className="text-[11px] font-semibold text-slate-600">
                    To turn off 2FA, confirm your password and current authenticator code:
                  </div>
                  <input
                    type="password"
                    placeholder="Current password"
                    value={disablePassword}
                    onChange={(e) => setDisablePassword(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs outline-none focus:border-teal-700"
                  />
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    placeholder="6-digit authenticator code"
                    value={disableCode}
                    onChange={(e) => setDisableCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold tracking-widest outline-none focus:border-teal-700"
                  />
                  <button
                    type="submit"
                    disabled={busy}
                    className="w-full rounded-lg border border-red-300 bg-red-50 py-2 text-xs font-bold text-red-700 hover:bg-red-100 disabled:opacity-60"
                  >
                    {busy ? 'Please wait…' : 'Disable 2FA'}
                  </button>
                </form>
              )}
            </div>
          ) : (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs text-slate-600">
              Your account is already verified via <strong>Email + OTP</strong>.
            </div>
          )}

          <button
            type="button"
            disabled={busy}
            onClick={() => void onSignOut()}
            className="flex w-full items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white py-2.5 text-xs font-extrabold text-slate-800 transition hover:bg-slate-100"
          >
            <LogOut className="h-4 w-4" />
            Sign Out of ShopWithUs
          </button>
        </div>
      </div>
    </div>
  );
}
