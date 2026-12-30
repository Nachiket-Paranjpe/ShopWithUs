import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, Check, Copy, ExternalLink, Loader2, ShieldCheck } from 'lucide-react';
import { AUTH_REGEX, type AuthMode, type AuthUser } from '@quicksync/shared';
import { api } from '../api';

interface ShopWithUsAuthViewProps {
  initialScreen?: 'signup' | 'signin';
  onAuthenticated: (user: AuthUser) => void;
}

const DEEP_TEAL = {
  header: 'linear-gradient(135deg,#0F172A 0%,#0F766E 100%)',
  bar: 'linear-gradient(90deg,#0F172A 0%,#0F766E 55%,#14B8A6 100%)',
  button: 'linear-gradient(135deg,#0F766E 0%,#0D9488 100%)',
  accent: '#0F766E',
  softBg: '#F0FDFA',
  softBorder: '#CCFBF1',
  softText: '#115E59',
  frameBg: '#F8FAFC',
  focusBorder: 'focus:border-teal-700',
  focusWithinBorder: 'focus-within:border-teal-700',
};

const CHARCOAL_GOLD = {
  header: 'linear-gradient(135deg,#18181B 0%,#292524 100%)',
  bar: 'linear-gradient(90deg,#18181B 0%,#78350F 55%,#D97706 100%)',
  button: 'linear-gradient(135deg,#92400E 0%,#B45309 100%)',
  accent: '#92400E',
  softBg: '#FFFBEB',
  softBorder: '#FDE68A',
  softText: '#78350F',
  frameBg: '#FAFAF9',
  focusBorder: 'focus:border-amber-700',
  focusWithinBorder: 'focus-within:border-amber-700',
};

export function ShopWithUsAuthView({
  initialScreen = 'signin',
  onAuthenticated,
}: ShopWithUsAuthViewProps) {
  const [screen, setScreen] = useState<'signup' | 'signin' | 'otp' | '2fa' | '2fa-setup' | 'forgot' | 'reset'>(initialScreen);
  const [authMode, setAuthMode] = useState<AuthMode>('password');
  const [optIn2fa, setOptIn2fa] = useState(false);
  const [setupUser, setSetupUser] = useState<AuthUser | null>(null);
  const [setup2faData, setSetup2faData] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [setup2faCode, setSetup2faCode] = useState('');
  const [setupRecoveryCodes, setSetupRecoveryCodes] = useState<string[] | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [resetCode, setResetCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [resetDevCode, setResetDevCode] = useState<string | null>(null);
  const [infoNotice, setInfoNotice] = useState<string | null>(null);
  const [otpDigits, setOtpDigits] = useState<string[]>(['', '', '', '', '', '']);
  const [pending2faToken, setPending2faToken] = useState<string | null>(null);
  const [twoFactorCode, setTwoFactorCode] = useState('');
  const [devCodeHint, setDevCodeHint] = useState<string | null>(null);
  const [resendIn, setResendIn] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [otpPurpose, setOtpPurpose] = useState<'signup' | 'signin'>(initialScreen);
  const digitRefs = useRef<Array<HTMLInputElement | null>>([]);

  useEffect(() => {
    if (resendIn <= 0) return;
    const timer = window.setInterval(() => {
      setResendIn((s) => (s > 0 ? s - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendIn]);

  const cleanEmail = email.trim().toLowerCase();
  const t = screen === 'signup' ? CHARCOAL_GOLD : DEEP_TEAL;

  const clearFieldError = (field: string) => {
    setFieldErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  };

  const validateFullName = (value: string): string | null => {
    const trimmed = value.trim();
    if (!trimmed) return 'Full name is required.';
    if (trimmed.length < 10) return 'Full name must be at least 10 characters.';
    if (trimmed.length > 20) return 'Full name must be 20 characters or fewer.';
    if (!AUTH_REGEX.fullName.test(trimmed)) {
      return 'Only letters, spaces, dots, hyphens, and apostrophes are allowed.';
    }
    return null;
  };

  const validateEmail = (value: string): string | null => {
    const trimmed = value.trim().toLowerCase();
    if (!trimmed) return 'Email address is required.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      return 'Enter a valid email address.';
    }
    return null;
  };

  const passwordRules = [
    { ok: /[A-Z]/.test(password), label: 'A–Z' },
    { ok: /[a-z]/.test(password), label: 'a–z' },
    { ok: /\d/.test(password), label: '0–9' },
    { ok: /[^A-Za-z0-9\s]/.test(password), label: 'Symbol' },
  ];

  async function handlePasswordSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const nextErrors: Record<string, string> = {};

    if (screen === 'signup') {
      const nameErr = validateFullName(fullName);
      if (nameErr) nextErrors.fullName = nameErr;
    }

    const emailErr = validateEmail(email);
    if (emailErr) nextErrors.email = emailErr;

    if (!password) {
      nextErrors.password = 'Password is required.';
    } else if (screen === 'signup' && !AUTH_REGEX.strongPassword.test(password)) {
      nextErrors.password =
        'Password must have 8+ chars with uppercase, lowercase, number, symbol, and no spaces.';
    }

    if (screen === 'signup') {
      if (!confirmPassword) {
        nextErrors.confirmPassword = 'Please confirm your password.';
      } else if (password !== confirmPassword) {
        nextErrors.confirmPassword = 'Passwords do not match.';
      }
    }

    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      return;
    }
    setFieldErrors({});

    setSubmitting(true);
    try {
      if (screen === 'signup') {
        const res = await api.signup({
          fullName: fullName.trim(),
          email: cleanEmail,
          password,
          confirmPassword,
        });
        onAuthenticated(res.user);
      } else {
        const res = await api.login({ email: cleanEmail, password });
        if (res.requires2fa && res.pending2faToken) {
          setPending2faToken(res.pending2faToken);
          setTwoFactorCode('');
          setScreen('2fa');
          return;
        }
        if (res.user) {
          if (optIn2fa && !res.user.twoFactorEnabled) {
            const setup = await api.setup2fa();
            setSetupUser(res.user);
            setSetup2faData({ secret: setup.secret, otpauthUri: setup.otpauthUri });
            setSetup2faCode('');
            setSetupRecoveryCodes(null);
            setScreen('2fa-setup');
            return;
          }
          onAuthenticated(res.user);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSendOtp(purpose: 'signup' | 'signin') {
    setError(null);
    const nextErrors: Record<string, string> = {};
    if (purpose === 'signup') {
      const nameErr = validateFullName(fullName);
      if (nameErr) nextErrors.fullName = nameErr;
    }
    const emailErr = validateEmail(email);
    if (emailErr) nextErrors.email = emailErr;

    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      return;
    }
    setFieldErrors({});

    setSubmitting(true);
    try {
      const res = await api.sendEmailOtp(email.trim().toLowerCase());
      setOtpPurpose(purpose);
      setOtpDigits(['', '', '', '', '', '']);
      setDevCodeHint(res.devCode ?? null);
      setResendIn(30);
      setScreen('otp');
      window.setTimeout(() => digitRefs.current[0]?.focus(), 50);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send code. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleVerifyOtp(e: FormEvent) {
    e.preventDefault();
    const code = otpDigits.join('');
    if (!AUTH_REGEX.otpCode.test(code)) {
      setError('Enter all 6 numeric digits of your code.');
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const cleanEmail = email.trim().toLowerCase();
      const res = await api.verifyEmailOtp(cleanEmail, code, fullName.trim() || undefined);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid code. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  function handleDigitChange(idx: number, raw: string) {
    const digits = raw.replace(/\D/g, '');
    if (digits.length > 1) {
      const next = [...otpDigits];
      for (let i = 0; i < 6 && i < digits.length; i += 1) {
        next[i] = digits[i];
      }
      setOtpDigits(next);
      const focusIdx = Math.min(5, digits.length - 1);
      digitRefs.current[focusIdx]?.focus();
      return;
    }
    const next = [...otpDigits];
    next[idx] = digits;
    setOtpDigits(next);
    if (digits && idx < 5) {
      digitRefs.current[idx + 1]?.focus();
    }
  }

  async function handleEnable2faInSignin(e: FormEvent) {
    e.preventDefault();
    if (!AUTH_REGEX.otpCode.test(setup2faCode.trim())) {
      setError('Enter the 6-digit code from your authenticator app.');
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const res = await api.enable2fa(setup2faCode.trim());
      setSetupUser(res.user);
      setSetupRecoveryCodes(res.recoveryCodes);
      setSetup2faCode('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Incorrect authenticator code. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleVerify2fa(e: FormEvent) {
    e.preventDefault();
    const cleaned = twoFactorCode.trim();
    if (!AUTH_REGEX.otpCode.test(cleaned) && !AUTH_REGEX.recoveryCode.test(cleaned)) {
      setError('Enter a 6-digit authenticator code or an 8-character recovery code.');
      return;
    }
    if (!pending2faToken) {
      setError('Verification session expired. Please sign in again.');
      setScreen('signin');
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const res = await api.verify2fa(pending2faToken, cleaned);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid verification code.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleForgotSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setInfoNotice(null);
    const emailErr = validateEmail(email);
    if (emailErr) {
      setFieldErrors({ email: emailErr });
      return;
    }
    setFieldErrors({});
    setSubmitting(true);
    try {
      const res = await api.forgotPassword(cleanEmail);
      setResetDevCode(res.devCode ?? null);
      setResetCode('');
      setNewPassword('');
      setConfirmNewPassword('');
      setScreen('reset');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send reset code.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleResetSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const nextErrors: Record<string, string> = {};
    if (!AUTH_REGEX.otpCode.test(resetCode.trim())) {
      nextErrors.resetCode = 'Enter the 6-digit verification code.';
    }
    if (!AUTH_REGEX.strongPassword.test(newPassword)) {
      nextErrors.newPassword =
        'Password must have 8+ chars with uppercase, lowercase, number, symbol, and no spaces.';
    }
    if (!confirmNewPassword) {
      nextErrors.confirmNewPassword = 'Please confirm your new password.';
    } else if (newPassword !== confirmNewPassword) {
      nextErrors.confirmNewPassword = 'Passwords do not match.';
    }
    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      return;
    }
    setFieldErrors({});
    setSubmitting(true);
    try {
      await api.resetPassword({
        email: cleanEmail,
        code: resetCode.trim(),
        newPassword,
        confirmPassword: confirmNewPassword,
      });
      setPassword('');
      setResetDevCode(null);
      setResetCode('');
      setNewPassword('');
      setConfirmNewPassword('');
      setAuthMode('password');
      setInfoNotice('Password reset successfully. Please sign in with your new password.');
      setScreen('signin');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not reset password.');
    } finally {
      setSubmitting(false);
    }
  }

  function handleFormSubmit(e: FormEvent) {
    e.preventDefault();
    if (screen === 'forgot') {
      void handleForgotSubmit(e);
      return;
    }
    if (screen === 'reset') {
      void handleResetSubmit(e);
      return;
    }
    if (screen === '2fa-setup') {
      void handleEnable2faInSignin(e);
      return;
    }
    if (screen === '2fa') {
      void handleVerify2fa(e);
      return;
    }
    if (authMode === 'otp' && (screen === 'signup' || screen === 'signin')) {
      void handleSendOtp(screen);
      return;
    }
    if (screen === 'otp') {
      void handleVerifyOtp(e);
      return;
    }
    void handlePasswordSubmit(e);
  }

  return (
    <div
      className="flex min-h-screen flex-col"
      style={{ background: t.frameBg }}
    >
      <header
        className="px-5 py-3.5 text-white shadow-sm"
        style={{ background: t.header }}
      >
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div
              className="flex h-9 w-9 items-center justify-center rounded-xl text-sm font-black tracking-tight"
              style={{
                background: 'rgba(255,255,255,0.12)',
                border: '1px solid rgba(255,255,255,0.2)',
              }}
            >
              SW
            </div>
            <div>
              <div className="text-sm font-extrabold leading-tight tracking-tight">ShopWithUs</div>
              <div className="text-[11px] leading-tight text-white/75">
                Everyday essentials, made simple
              </div>
            </div>
          </div>
        </div>
      </header>

      <main className="flex flex-1 items-center justify-center p-5 sm:p-8">
        <div className="w-full max-w-md overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-[0_12px_36px_rgba(24,24,27,0.08)]">
          <div className="h-1.5 w-full" style={{ background: t.bar }} />
          <div className="p-6 sm:p-7">
            {screen === 'forgot' ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setFieldErrors({});
                    setScreen('signin');
                  }}
                  className="mb-4 inline-flex items-center gap-1 text-xs font-bold hover:underline"
                  style={{ color: t.accent }}
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  Back to Sign In
                </button>
                <h2 className="text-xl font-extrabold tracking-tight text-zinc-900">
                  Forgot password
                </h2>
                <p className="mt-1 text-xs text-stone-500">
                  Enter your registered email address and we&apos;ll send a 6-digit reset code.
                </p>

                {error && (
                  <div className="mt-4 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700">
                    {error}
                  </div>
                )}

                <form onSubmit={handleFormSubmit} noValidate className="mt-5 space-y-4">
                  <div>
                    <label className="mb-1 block text-xs font-bold text-zinc-800">
                      Email Address <span className="text-red-600">*</span>
                    </label>
                    <input
                      type="email"
                      required
                      aria-invalid={Boolean(fieldErrors.email)}
                      placeholder="you@example.com"
                      value={email}
                      onChange={(e) => {
                        setEmail(e.target.value);
                        clearFieldError('email');
                      }}
                      className={`w-full rounded-xl border bg-stone-50 px-3.5 py-2.5 text-sm font-medium text-zinc-900 outline-none ${
                        fieldErrors.email
                          ? 'border-red-400 focus:border-red-500'
                          : `border-stone-300 ${t.focusBorder}`
                      }`}
                    />
                    {fieldErrors.email && (
                      <p className="mt-1 text-[11px] font-medium text-red-600">{fieldErrors.email}</p>
                    )}
                  </div>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl py-3 text-sm font-extrabold text-white shadow-sm transition hover:opacity-95 disabled:opacity-60"
                    style={{ background: t.button }}
                  >
                    {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                    Send Reset Code
                  </button>
                </form>
              </>
            ) : screen === 'reset' ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setFieldErrors({});
                    setScreen('forgot');
                  }}
                  className="mb-4 inline-flex items-center gap-1 text-xs font-bold hover:underline"
                  style={{ color: t.accent }}
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  Change email
                </button>
                <h2 className="text-xl font-extrabold tracking-tight text-zinc-900">
                  Reset password
                </h2>
                <p className="mt-1 text-xs text-stone-500">
                  Code sent to <strong className="text-zinc-900">{cleanEmail}</strong>
                </p>

                {resetDevCode && (
                  <div
                    className="mt-3 rounded-xl px-3.5 py-2 text-xs font-semibold"
                    style={{
                      background: t.softBg,
                      color: t.softText,
                      border: `1px solid ${t.softBorder}`,
                    }}
                  >
                    Reset code: <span className="font-black tracking-widest">{resetDevCode}</span>
                  </div>
                )}

                {error && (
                  <div className="mt-4 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700">
                    {error}
                  </div>
                )}

                <form onSubmit={handleFormSubmit} noValidate className="mt-5 space-y-3.5">
                  <div>
                    <label className="mb-1 block text-xs font-bold text-zinc-800">
                      6-Digit Reset Code <span className="text-red-600">*</span>
                    </label>
                    <input
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      placeholder="123456"
                      value={resetCode}
                      onChange={(e) => {
                        setResetCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                        clearFieldError('resetCode');
                      }}
                      className={`w-full rounded-xl border bg-stone-50 px-3.5 py-2.5 text-center text-base font-extrabold tracking-[0.25em] text-zinc-900 outline-none ${
                        fieldErrors.resetCode ? 'border-red-400 focus:border-red-500' : `border-stone-300 ${t.focusBorder}`
                      }`}
                    />
                    {fieldErrors.resetCode && (
                      <p className="mt-1 text-[11px] font-medium text-red-600">{fieldErrors.resetCode}</p>
                    )}
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-bold text-zinc-800">
                      New Password <span className="text-red-600">*</span>
                    </label>
                    <input
                      type="password"
                      placeholder="Min. 8 characters"
                      value={newPassword}
                      onChange={(e) => {
                        setNewPassword(e.target.value);
                        clearFieldError('newPassword');
                      }}
                      className={`w-full rounded-xl border bg-stone-50 px-3.5 py-2.5 text-sm text-zinc-900 outline-none ${
                        fieldErrors.newPassword ? 'border-red-400 focus:border-red-500' : `border-stone-300 ${t.focusBorder}`
                      }`}
                    />
                    {fieldErrors.newPassword && (
                      <p className="mt-1 text-[11px] font-medium text-red-600">{fieldErrors.newPassword}</p>
                    )}
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-bold text-zinc-800">
                      Confirm New Password <span className="text-red-600">*</span>
                    </label>
                    <input
                      type="password"
                      placeholder="Re-enter new password"
                      value={confirmNewPassword}
                      onChange={(e) => {
                        setConfirmNewPassword(e.target.value);
                        clearFieldError('confirmNewPassword');
                      }}
                      className={`w-full rounded-xl border bg-stone-50 px-3.5 py-2.5 text-sm text-zinc-900 outline-none ${
                        fieldErrors.confirmNewPassword ? 'border-red-400 focus:border-red-500' : `border-stone-300 ${t.focusBorder}`
                      }`}
                    />
                    {fieldErrors.confirmNewPassword && (
                      <p className="mt-1 text-[11px] font-medium text-red-600">
                        {fieldErrors.confirmNewPassword}
                      </p>
                    )}
                  </div>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl py-3 text-sm font-extrabold text-white shadow-sm transition hover:opacity-95 disabled:opacity-60"
                    style={{ background: t.button }}
                  >
                    {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                    Save New Password
                  </button>
                </form>
              </>
            ) : screen === '2fa-setup' && setup2faData && setupUser ? (
              <>
                <div className="mb-3 inline-flex items-center gap-2 rounded-full bg-teal-50 px-3 py-1 text-xs font-bold text-teal-800">
                  <ShieldCheck className="h-4 w-4" />
                  Optional Two-Factor Setup
                </div>
                <h2 className="text-xl font-extrabold tracking-tight text-zinc-900">
                  {setupRecoveryCodes ? 'Save your recovery codes' : 'Set up Authenticator App'}
                </h2>
                <p className="mt-1 text-xs text-stone-500">
                  {setupRecoveryCodes
                    ? 'Two-factor authentication is now active. Store these one-time codes safely in case you lose access to your app.'
                    : 'Copy this key into Google Authenticator, Microsoft Authenticator, or Authy, then enter the 6-digit code below.'}
                </p>

                {error && (
                  <div className="mt-4 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700">
                    {error}
                  </div>
                )}

                {setupRecoveryCodes ? (
                  <div className="mt-5 space-y-4">
                    <div className="grid grid-cols-2 gap-2 rounded-xl border border-teal-200 bg-teal-50 p-3.5 font-mono text-xs font-bold text-slate-900">
                      {setupRecoveryCodes.map((code) => (
                        <div key={code} className="rounded-lg border border-teal-200 bg-white px-2.5 py-1.5 text-center">
                          {code}
                        </div>
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={() => onAuthenticated(setupUser)}
                      className="flex min-h-[48px] w-full items-center justify-center rounded-xl py-3 text-sm font-extrabold text-white shadow-sm transition hover:opacity-95"
                      style={{ background: t.button }}
                    >
                      Continue to ShopWithUs
                    </button>
                  </div>
                ) : (
                  <form onSubmit={handleFormSubmit} noValidate className="mt-5 space-y-4">
                    <div className="flex items-center gap-2 rounded-xl border border-stone-300 bg-stone-50 px-3.5 py-2.5">
                      <code className="flex-1 truncate text-xs font-bold tracking-wider text-zinc-900">
                        {setup2faData.secret}
                      </code>
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard.writeText(setup2faData.secret).then(() => {
                            setCopiedSecret(true);
                            window.setTimeout(() => setCopiedSecret(false), 2000);
                          });
                        }}
                        className="inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-xs font-bold text-zinc-700 shadow-sm hover:bg-stone-100"
                      >
                        {copiedSecret ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                        {copiedSecret ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                    <a
                      href={setup2faData.otpauthUri}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-teal-300 bg-teal-50 px-3 py-2.5 text-xs font-bold text-teal-800 hover:bg-teal-100 sm:hidden"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      Open Authenticator App
                    </a>
                    <div>
                      <label className="mb-1 block text-xs font-bold text-zinc-800">
                        6-Digit Code from App <span className="text-red-600">*</span>
                      </label>
                      <input
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={6}
                        autoFocus
                        placeholder="123456"
                        value={setup2faCode}
                        onChange={(e) => {
                          setError(null);
                          setSetup2faCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                        }}
                        className={`min-h-[48px] w-full rounded-xl border border-stone-300 bg-stone-50 px-3.5 py-3 text-center text-base font-extrabold tracking-[0.25em] text-zinc-900 outline-none ${t.focusBorder}`}
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={submitting}
                      className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl py-3 text-sm font-extrabold text-white shadow-sm transition hover:opacity-95 disabled:opacity-60"
                      style={{ background: t.button }}
                    >
                      {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                      Confirm &amp; Enable
                    </button>
                    <button
                      type="button"
                      onClick={() => onAuthenticated(setupUser)}
                      className="w-full py-2 text-center text-xs font-bold text-stone-500 hover:text-zinc-800 hover:underline"
                    >
                      Skip for now
                    </button>
                  </form>
                )}
              </>
            ) : screen === '2fa' ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setPending2faToken(null);
                    setTwoFactorCode('');
                    setScreen('signin');
                  }}
                  className="mb-4 inline-flex items-center gap-1 text-xs font-bold hover:underline"
                  style={{ color: t.accent }}
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  Back to Sign In
                </button>
                <h2 className="text-xl font-extrabold tracking-tight text-zinc-900">
                  Two-Factor Verification
                </h2>
                <p className="mt-1 text-xs text-stone-500">
                  <span className="sm:hidden">
                    Open your authenticator app on this phone, then paste the 6-digit code (or a recovery code).
                  </span>
                  <span className="hidden sm:inline">
                    Enter the 6-digit code from your phone&apos;s authenticator app or a recovery code.
                  </span>
                </p>

                {infoNotice && (
                  <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-800">
                    {infoNotice}
                  </div>
                )}

                {error && (
                  <div className="mt-4 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700">
                    {error}
                  </div>
                )}

                <form onSubmit={handleFormSubmit} noValidate className="mt-5 space-y-4">
                  <div>
                    <label className="mb-1 block text-xs font-bold text-zinc-800">
                      Authenticator or Recovery Code <span className="text-red-600">*</span>
                    </label>
                    <input
                      type="text"
                      inputMode="text"
                      autoComplete="one-time-code"
                      required
                      autoFocus
                      placeholder="123456 or XXXX-XXXX"
                      value={twoFactorCode}
                      onChange={(e) => {
                        setError(null);
                        setTwoFactorCode(e.target.value.trim());
                      }}
                      className={`min-h-[48px] w-full rounded-xl border border-stone-300 bg-stone-50 px-3.5 py-3 text-center text-base font-extrabold tracking-[0.2em] text-zinc-900 outline-none ${t.focusBorder}`}
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl py-3 text-sm font-extrabold text-white shadow-sm transition hover:opacity-95 disabled:opacity-60"
                    style={{ background: t.button }}
                  >
                    {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                    Verify &amp; Sign In
                  </button>
                </form>
              </>
            ) : screen === 'otp' ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setScreen(otpPurpose);
                  }}
                  className="mb-4 inline-flex items-center gap-1 text-xs font-bold hover:underline"
                  style={{ color: t.accent }}
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  Change email
                </button>
                <h2 className="text-xl font-extrabold tracking-tight text-zinc-900">Enter code</h2>
                <p className="mt-1 text-xs text-stone-500">
                  Sent to <strong className="text-zinc-900">{email.trim().toLowerCase()}</strong>
                </p>

                {devCodeHint && (
                  <div
                    className="mt-3 rounded-xl px-3.5 py-2 text-xs font-semibold"
                    style={{
                      background: t.softBg,
                      color: t.softText,
                      border: `1px solid ${t.softBorder}`,
                    }}
                  >
                    Verification code: <span className="font-black tracking-widest">{devCodeHint}</span>
                  </div>
                )}

                {infoNotice && (
                  <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-800">
                    {infoNotice}
                  </div>
                )}

                {error && (
                  <div className="mt-4 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700">
                    {error}
                  </div>
                )}

                <form onSubmit={handleFormSubmit} className="mt-6">
                  <div className="grid grid-cols-6 gap-2">
                    {otpDigits.map((digit, idx) => (
                      <input
                        key={idx}
                        ref={(el) => {
                          digitRefs.current[idx] = el;
                        }}
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        value={digit}
                        onChange={(e) => handleDigitChange(idx, e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Backspace' && !otpDigits[idx] && idx > 0) {
                            digitRefs.current[idx - 1]?.focus();
                          }
                        }}
                        className="h-12 w-full rounded-xl text-center text-lg font-extrabold tabular-nums outline-none transition"
                        style={{
                          background: digit ? t.softBg : '#F8FAFC',
                          color: '#0F172A',
                          border: `1.5px solid ${digit ? t.accent : '#CBD5E1'}`,
                        }}
                      />
                    ))}
                  </div>

                  <button
                    type="submit"
                    disabled={submitting}
                    className="mt-6 flex w-full items-center justify-center gap-2 rounded-xl py-3 text-sm font-extrabold text-white shadow-sm transition hover:opacity-95 disabled:opacity-60"
                    style={{ background: t.button }}
                  >
                    {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                    Verify &amp; Continue
                  </button>
                </form>

                <p className="mt-4 text-center text-xs text-stone-500">
                  Didn&apos;t get the code?{' '}
                  {resendIn > 0 ? (
                    <span className="font-bold text-zinc-900">Resend in {resendIn}s</span>
                  ) : (
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void handleSendOtp(otpPurpose)}
                      className="font-bold hover:underline"
                      style={{ color: t.accent }}
                    >
                      Resend code
                    </button>
                  )}
                </p>
              </>
            ) : (
              <>
                <div
                  className="mb-4 inline-flex h-11 w-11 items-center justify-center rounded-2xl text-sm font-black"
                  style={{
                    background: t.softBg,
                    color: t.accent,
                    border: `1px solid ${t.softBorder}`,
                  }}
                >
                  SW
                </div>
                <h2 className="text-xl font-extrabold tracking-tight text-zinc-900">
                  {screen === 'signup' ? 'Create your account' : 'Welcome back'}
                </h2>

                <div className="mt-4 grid grid-cols-2 gap-1 rounded-xl border border-stone-200 bg-stone-100 p-1">
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setAuthMode('password');
                    }}
                    className={`rounded-lg py-2 text-xs font-bold transition ${
                      authMode === 'password' ? 'bg-white shadow-sm' : 'hover:opacity-80'
                    }`}
                    style={{ color: authMode === 'password' ? t.accent : '#64748B' }}
                  >
                    Email + Password
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setAuthMode('otp');
                    }}
                    className={`rounded-lg py-2 text-xs font-bold transition ${
                      authMode === 'otp' ? 'bg-white shadow-sm' : 'hover:opacity-80'
                    }`}
                    style={{ color: authMode === 'otp' ? t.accent : '#64748B' }}
                  >
                    Email + OTP
                  </button>
                </div>

                {infoNotice && (
                  <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-800">
                    {infoNotice}
                  </div>
                )}

                {error && (
                  <div className="mt-4 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700">
                    {error}
                  </div>
                )}

                <form onSubmit={handleFormSubmit} noValidate className="mt-5 space-y-3.5">
                  {screen === 'signup' && (
                    <div>
                      <label className="mb-1 block text-xs font-bold text-zinc-800">
                        Full Name <span className="text-red-600">*</span>
                      </label>
                      <input
                        type="text"
                        required
                        aria-invalid={Boolean(fieldErrors.fullName)}
                        maxLength={20}
                        placeholder="Your name (10–20 characters)"
                        value={fullName}
                        onChange={(e) => {
                          setFullName(e.target.value);
                          clearFieldError('fullName');
                        }}
                        className={`w-full rounded-xl border bg-stone-50 px-3.5 py-2.5 text-sm font-medium text-zinc-900 outline-none ${
                          fieldErrors.fullName ? 'border-red-400 focus:border-red-500' : `border-stone-300 ${t.focusBorder}`
                        }`}
                      />
                      {fieldErrors.fullName && (
                        <p className="mt-1 text-[11px] font-medium text-red-600">{fieldErrors.fullName}</p>
                      )}
                    </div>
                  )}

                  <div>
                    <label className="mb-1 block text-xs font-bold text-zinc-800">
                      Email Address <span className="text-red-600">*</span>
                    </label>
                    <input
                      type="email"
                      required
                      aria-invalid={Boolean(fieldErrors.email)}
                      placeholder="you@example.com"
                      value={email}
                      onChange={(e) => {
                        setEmail(e.target.value);
                        clearFieldError('email');
                      }}
                      className={`w-full rounded-xl border bg-stone-50 px-3.5 py-2.5 text-sm font-medium text-zinc-900 outline-none ${
                        fieldErrors.email
                          ? 'border-red-400 focus:border-red-500'
                          : `border-stone-300 ${t.focusBorder}`
                      }`}
                    />
                    {fieldErrors.email && (
                      <p className="mt-1 text-[11px] font-medium text-red-600">
                        {fieldErrors.email}
                      </p>
                    )}
                  </div>

                  {authMode === 'password' ? (
                    <>
                      <div>
                        <div className="mb-1 flex items-center justify-between">
                          <label className="text-xs font-bold text-zinc-800">
                            Password <span className="text-red-600">*</span>
                          </label>
                          {screen === 'signup' ? (
                            <button
                              type="button"
                              onClick={() => {
                                setError(null);
                                setFieldErrors({});
                                setAuthMode('otp');
                              }}
                              className="text-xs font-semibold hover:underline"
                              style={{ color: t.accent }}
                            >
                              Use OTP instead
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setError(null);
                                setInfoNotice(null);
                                setFieldErrors({});
                                setScreen('forgot');
                              }}
                              className="text-xs font-semibold hover:underline"
                              style={{ color: t.accent }}
                            >
                              Forgot password?
                            </button>
                          )}
                        </div>
                        <input
                          type="password"
                          required
                          aria-invalid={Boolean(fieldErrors.password)}
                          placeholder={screen === 'signup' ? 'Min. 8 characters' : 'Enter your password'}
                          value={password}
                          onChange={(e) => {
                            setPassword(e.target.value);
                            clearFieldError('password');
                          }}
                          className={`w-full rounded-xl border bg-stone-50 px-3.5 py-2.5 text-sm text-zinc-900 outline-none ${
                            fieldErrors.password ? 'border-red-400 focus:border-red-500' : `border-stone-300 ${t.focusBorder}`
                          }`}
                        />
                        {fieldErrors.password && (
                          <p className="mt-1 text-[11px] font-medium text-red-600">{fieldErrors.password}</p>
                        )}
                      </div>

                      {screen === 'signin' && (
                        <label
                          className="flex cursor-pointer items-start gap-2.5 rounded-xl px-3 py-2.5 text-xs"
                          style={{
                            background: t.softBg,
                            border: `1px solid ${t.softBorder}`,
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={optIn2fa}
                            onChange={(e) => setOptIn2fa(e.target.checked)}
                            className="mt-0.5 h-4 w-4 rounded accent-teal-700"
                          />
                          <span>
                            <span className="block font-bold text-zinc-900">
                              Enable Two-Factor Authentication (2FA)
                            </span>
                            <span className="block text-[11px] text-stone-600">
                              Optional: set up an authenticator app right after signing in.
                            </span>
                          </span>
                        </label>
                      )}

                      {screen === 'signup' && (
                        <div>
                          <div className="mb-1.5 grid grid-cols-2 gap-x-3 gap-y-0.5 leading-none">
                            {passwordRules.map((rule) => {
                              const showFail = password.length > 0 && !rule.ok;
                              return (
                                <span
                                  key={rule.label}
                                  className={`inline-flex items-center gap-0.5 whitespace-nowrap text-[10px] font-semibold ${
                                    rule.ok
                                      ? 'text-emerald-700'
                                      : showFail
                                        ? 'text-rose-600'
                                        : 'text-stone-500'
                                  }`}
                                >
                                  <span aria-hidden="true" className="w-3 text-center font-extrabold">
                                    {rule.ok ? '✓' : '✕'}
                                  </span>
                                  {rule.label}
                                </span>
                              );
                            })}
                          </div>
                          <label className="mb-1 block text-xs font-bold text-zinc-800">
                            Confirm Password <span className="text-red-600">*</span>
                          </label>
                          <input
                            type="password"
                            required
                            aria-invalid={Boolean(fieldErrors.confirmPassword)}
                            placeholder="Re-enter your password"
                            value={confirmPassword}
                            onChange={(e) => {
                              setConfirmPassword(e.target.value);
                              clearFieldError('confirmPassword');
                            }}
                            className={`w-full rounded-xl border bg-stone-50 px-3.5 py-2.5 text-sm text-zinc-900 outline-none ${
                              fieldErrors.confirmPassword
                                ? 'border-red-400 focus:border-red-500'
                                : `border-stone-300 ${t.focusBorder}`
                            }`}
                          />
                          {fieldErrors.confirmPassword && (
                            <p className="mt-1 text-[11px] font-medium text-red-600">
                              {fieldErrors.confirmPassword}
                            </p>
                          )}
                        </div>
                      )}
                    </>
                  ) : (
                    <div
                      className="rounded-xl px-3.5 py-2.5 text-xs"
                      style={{
                        background: t.softBg,
                        color: t.softText,
                        border: `1px solid ${t.softBorder}`,
                      }}
                    >
                      We&apos;ll send a 6-digit code to your email address.
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={submitting}
                    className="mt-1 flex w-full items-center justify-center gap-2 rounded-xl py-3 text-sm font-extrabold text-white shadow-sm transition hover:opacity-95 disabled:opacity-60"
                    style={{ background: t.button }}
                  >
                    {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                    {authMode === 'otp'
                      ? 'Send Code'
                      : screen === 'signup'
                        ? 'Create Account'
                        : 'Sign In'}
                  </button>
                </form>

                <p className="mt-5 text-center text-xs text-stone-500">
                  {screen === 'signup' ? (
                    <>
                      Already have an account?{' '}
                      <button
                        type="button"
                        onClick={() => {
                          setError(null);
                          setScreen('signin');
                        }}
                        className="font-extrabold hover:underline"
                        style={{ color: t.accent }}
                      >
                        Sign In
                      </button>
                    </>
                  ) : (
                    <>
                      New here?{' '}
                      <button
                        type="button"
                        onClick={() => {
                          setError(null);
                          setScreen('signup');
                        }}
                        className="font-extrabold hover:underline"
                        style={{ color: t.accent }}
                      >
                        Create an account
                      </button>
                    </>
                  )}
                </p>
              </>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
