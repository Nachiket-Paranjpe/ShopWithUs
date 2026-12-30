import { describe, expect, it } from 'vitest';
import {
  buildOtpAuthUri,
  computeTotpCode,
  consumeRecoveryCode,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  signPending2faToken,
  verifyPending2faToken,
  verifyTotpCode,
} from './totp.js';
import { app } from './index.js';

function randomMobile(): string {
  const suffix = String(Math.floor(10000000 + Math.random() * 89999999));
  return `98${suffix}`;
}

function cookieFrom(res: Response): string {
  const cookies =
    typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : (res.headers.get('set-cookie') ?? '').split(/,(?=\s*[^;=]+=)/);
  const swuCookies = cookies
    .map((c) => c.trim().split(';')[0])
    .filter((c) => c.startsWith('swu_sid='));
  return swuCookies[swuCookies.length - 1] ?? '';
}

describe('TOTP & recovery code primitives', () => {
  it('generates valid Base32 secret, otpauth URI, and verifies within ±30s drift', () => {
    const secret = generateTotpSecret(20);
    const uri = buildOtpAuthUri({ issuer: 'ShopWithUs', accountLabel: '+919876543210', secret });
    expect(uri.startsWith('otpauth://totp/ShopWithUs:')).toBe(true);
    expect(uri).toContain(`secret=${secret}`);

    const now = Date.now();
    const current = computeTotpCode(secret, now, 0);
    const prev = computeTotpCode(secret, now, -1);
    const far = computeTotpCode(secret, now, -3);

    expect(verifyTotpCode(secret, current, now)).toBe(true);
    expect(verifyTotpCode(secret, prev, now)).toBe(true);
    expect(verifyTotpCode(secret, far, now)).toBe(false);
    expect(verifyTotpCode(secret, 'abcdef', now)).toBe(false);
  });

  it('consumes each recovery code exactly once', () => {
    const codes = generateRecoveryCodes(8);
    expect(codes).toHaveLength(8);
    const hashes = codes.map((c) => hashRecoveryCode(c, 'user-1'));

    const first = consumeRecoveryCode(hashes, codes[0], 'user-1');
    expect(first.matched).toBe(true);
    expect(first.remainingHashes).toHaveLength(7);

    const replay = consumeRecoveryCode(first.remainingHashes, codes[0], 'user-1');
    expect(replay.matched).toBe(false);

    const wrong = consumeRecoveryCode(first.remainingHashes, '0000-0000', 'user-1');
    expect(wrong.matched).toBe(false);
  });

  it('rejects tampered and expired pending2fa tokens', () => {
    const token = signPending2faToken('u-1', '9876543210', 60_000);
    expect(verifyPending2faToken(token)?.userId).toBe('u-1');
    expect(verifyPending2faToken(`${token}x`)).toBeNull();

    const expired = signPending2faToken('u-1', '9876543210', -1_000);
    expect(verifyPending2faToken(expired)).toBeNull();
  });
});

describe('Auth validation, single auth-mode enforcement & 2FA HTTP flow', () => {
  it('enforces strict signup regexes and full 2FA lifecycle', async () => {
    const mobile = randomMobile();

    // Negative: name < 10 chars
    const shortName = await app.request('/api/auth/signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Short',
        mobile,
        password: 'Password@123',
        confirmPassword: 'Password@123',
      }),
    });
    expect(shortName.status).toBe(400);

    // Negative: repeated digits mobile
    const badMobile = await app.request('/api/auth/signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Atharva Kulkarni',
        mobile: '9999999999',
        password: 'Password@123',
        confirmPassword: 'Password@123',
      }),
    });
    expect(badMobile.status).toBe(400);

    // Negative: weak password
    const weakPw = await app.request('/api/auth/signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Atharva Kulkarni',
        mobile,
        password: 'password',
        confirmPassword: 'password',
      }),
    });
    expect(weakPw.status).toBe(400);

    // Positive: valid signup
    const signup = await app.request('/api/auth/signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Atharva Kulkarni',
        mobile,
        password: 'Password@123',
        confirmPassword: 'Password@123',
      }),
    });
    expect(signup.status).toBe(201);
    const sessionCookie = cookieFrom(signup);

    // Positive: unverified user who hasn't completed first sign-in can retry signup cleanly (no 409)
    const retryUnverified = await app.request('/api/auth/signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Atharva Kulkarni',
        mobile,
        password: 'Password@123',
        confirmPassword: 'Password@123',
      }),
    });
    expect(retryUnverified.status).toBe(201);

    // Negative: password user attempting OTP sign-in is informed & asked to register with OTP mode
    const otpMismatch = await app.request('/api/auth/otp/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mobile, purpose: 'signin' }),
    });
    expect(otpMismatch.status).toBe(409);
    const mismatchBody = (await otpMismatch.json()) as { code?: string; error: string };
    expect(mismatchBody.code).toBe('AUTH_MODE_MISMATCH');

    // Negative: 3 failed password retries allowed; warn on 3rd and lock account for 30 mins on 4th
    const fail1 = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mobile, password: 'WrongPassword@1' }),
    });
    expect(fail1.status).toBe(401);

    const fail2 = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mobile, password: 'WrongPassword@1' }),
    });
    expect(fail2.status).toBe(401);

    const fail3 = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mobile, password: 'WrongPassword@1' }),
    });
    expect(fail3.status).toBe(401);
    const fail3Body = (await fail3.json()) as { suggestForgotPassword?: boolean; error: string };
    expect(fail3Body.suggestForgotPassword).toBe(true);
    expect(fail3Body.error.toLowerCase()).toContain('forgot password');
    expect(fail3Body.error).toContain('30 minutes');

    const fail4 = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mobile, password: 'WrongPassword@1' }),
    });
    expect(fail4.status).toBe(423);

    // Even correct password is blocked while locked out
    const whileLocked = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mobile, password: 'Password@123' }),
    });
    expect(whileLocked.status).toBe(423);

    // Positive: forgot password sends reset code & resets password (and clears lockout)
    const forgot = await app.request('/api/auth/password/forgot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mobile }),
    });
    expect(forgot.status).toBe(200);
    const { devCode } = (await forgot.json()) as { devCode?: string };
    expect(devCode).toMatch(/^\d{6}$/);

    const badReset = await app.request('/api/auth/password/reset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mobile,
        code: '000000',
        newPassword: 'NewPassword@456',
        confirmPassword: 'NewPassword@456',
      }),
    });
    expect(badReset.status).toBe(401);

    const okReset = await app.request('/api/auth/password/reset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mobile,
        code: devCode,
        newPassword: 'NewPassword@456',
        confirmPassword: 'NewPassword@456',
      }),
    });
    expect(okReset.status).toBe(200);

    // Login with old password fails, login with new password succeeds
    const oldPwLogin = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mobile, password: 'Password@123' }),
    });
    expect(oldPwLogin.status).toBe(401);

    const newPwLogin = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mobile, password: 'NewPassword@456' }),
    });
    expect(newPwLogin.status).toBe(200);

    // Positive: 2FA setup
    const setup = await app.request('/api/auth/2fa/setup', {
      method: 'POST',
      headers: { Cookie: sessionCookie },
    });
    expect(setup.status).toBe(200);
    const { secret } = (await setup.json()) as { secret: string };

    // Negative: enable with wrong TOTP code
    const badEnable = await app.request('/api/auth/2fa/enable', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
      body: JSON.stringify({ code: '000000' }),
    });
    expect(badEnable.status).toBe(401);

    // Positive: enable with valid TOTP code
    const validCode = computeTotpCode(secret);
    const enable = await app.request('/api/auth/2fa/enable', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
      body: JSON.stringify({ code: validCode }),
    });
    expect(enable.status).toBe(200);
    const { recoveryCodes } = (await enable.json()) as { recoveryCodes: string[] };
    expect(recoveryCodes).toHaveLength(8);

    // Positive: login now triggers 2FA challenge
    const login = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mobile, password: 'NewPassword@456' }),
    });
    expect(login.status).toBe(200);
    const loginBody = (await login.json()) as { requires2fa: boolean; pending2faToken: string };
    expect(loginBody.requires2fa).toBe(true);

    // Negative: verify 2FA with invalid code
    const badVerify = await app.request('/api/auth/2fa/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pending2faToken: loginBody.pending2faToken, code: '111111' }),
    });
    expect(badVerify.status).toBe(401);

    // Positive: verify 2FA with recovery code (once)
    const recOk = await app.request('/api/auth/2fa/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pending2faToken: loginBody.pending2faToken, code: recoveryCodes[0] }),
    });
    expect(recOk.status).toBe(200);
    const recBody = (await recOk.json()) as { authenticated: boolean; usedRecoveryCode: boolean };
    expect(recBody.authenticated).toBe(true);
    expect(recBody.usedRecoveryCode).toBe(true);

    // Negative: replay same recovery code
    const recReplay = await app.request('/api/auth/2fa/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pending2faToken: loginBody.pending2faToken, code: recoveryCodes[0] }),
    });
    expect(recReplay.status).toBe(401);

    // Negative: disable 2FA with wrong password
    const badDisable = await app.request('/api/auth/2fa/disable', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
      body: JSON.stringify({ password: 'WrongPassword@1', code: computeTotpCode(secret) }),
    });
    expect(badDisable.status).toBe(401);

    // Positive: disable 2FA with valid password + TOTP code
    const okDisable = await app.request('/api/auth/2fa/disable', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
      body: JSON.stringify({ password: 'NewPassword@456', code: computeTotpCode(secret) }),
    });
    expect(okDisable.status).toBe(200);
  });
});
