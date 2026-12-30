import {
  createHash,
  randomBytes,
  randomInt,
  scrypt as scryptCallback,
  timingSafeEqual,
} from 'node:crypto';
import { promisify } from 'node:util';
import { config } from './config.js';

const scryptAsync = promisify(scryptCallback);
const SCRYPT_KEY_LEN = 64;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString('hex');
  const derived = (await scryptAsync(password, salt, SCRYPT_KEY_LEN)) as Buffer;
  return `scrypt:${salt}:${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, storedHash: string | null): Promise<boolean> {
  if (!storedHash) return false;
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hexDigest] = parts;
  if (!salt || !hexDigest) return false;
  try {
    const expected = Buffer.from(hexDigest, 'hex');
    const derived = (await scryptAsync(password, salt, expected.length)) as Buffer;
    if (derived.length !== expected.length) return false;
    return timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function generateOtpCode(): string {
  return String(randomInt(100000, 1000000));
}

export function hashOtpCode(code: string, mobile: string): string {
  const pepper = process.env.QUICKSYNC_VAULT_KEY || 'dev-otp-pepper';
  return createHash('sha256')
    .update(`${pepper}:${mobile}:${code}`, 'utf8')
    .digest('hex');
}

export function verifyOtpCode(code: string, mobile: string, storedHash: string): boolean {
  const candidate = Buffer.from(hashOtpCode(code, mobile), 'hex');
  const expected = Buffer.from(storedHash, 'hex');
  if (candidate.length !== expected.length) return false;
  return timingSafeEqual(candidate, expected);
}

export interface SendOtpResult {
  sent: boolean;
  provider: 'dev' | 'authkey' | 'smsgatewayhub' | 'smshorizon' | 'fast2sms';
  devCode?: string;
  error?: string;
}

/**
 * Pluggable SMS OTP dispatcher supporting Authkey.io, SMSGatewayHub, SmsHorizon,
 * and a zero-cost local dev fallback for non-production environments.
 */
export async function sendSmsOtp(mobile: string, code: string): Promise<SendOtpResult> {
  const provider = config.smsProvider;

  if (!provider || provider === 'dev') {
    if (config.isProduction) {
      return {
        sent: false,
        provider: 'dev',
        error: 'SMS verification is not configured yet. Please use Mobile + Password for now.',
      };
    }
    console.info(`[otp-dev] Verification code for +91${mobile}: ${code}`);
    return { sent: true, provider: 'dev', devCode: code };
  }

  const message = `Your verification code is ${code}. It is valid for 10 minutes. For your security, do not share this code with anyone. - ShopWithUs`;

  try {
    if (provider === 'authkey') {
      if (!config.smsApiKey) {
        return { sent: false, provider, error: 'Authkey API key is missing.' };
      }
      const url = new URL('https://api.authkey.io/request');
      url.searchParams.set('authkey', config.smsApiKey);
      url.searchParams.set('mobile', mobile);
      url.searchParams.set('country_code', '91');
      if (config.smsTemplateId) {
        url.searchParams.set('sid', config.smsTemplateId);
        url.searchParams.set('otp', code);
      } else {
        url.searchParams.set('sms', message);
        if (config.smsSenderId) url.searchParams.set('sender', config.smsSenderId);
      }
      const res = await fetch(url.toString(), { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) {
        return { sent: false, provider, error: `Could not send code right now (HTTP ${res.status}).` };
      }
      return { sent: true, provider };
    }

    if (provider === 'smsgatewayhub') {
      if (!config.smsApiKey || !config.smsSenderId) {
        return { sent: false, provider, error: 'SMSGatewayHub credentials are incomplete.' };
      }
      const url = new URL('https://www.smsgatewayhub.com/api/mt/SendSMS');
      url.searchParams.set('APIKey', config.smsApiKey);
      url.searchParams.set('senderid', config.smsSenderId);
      url.searchParams.set('channel', '2');
      url.searchParams.set('DCS', '0');
      url.searchParams.set('flashsms', '0');
      url.searchParams.set('number', `91${mobile}`);
      url.searchParams.set('text', message);
      url.searchParams.set('route', '1');
      if (config.smsEntityId) url.searchParams.set('EntityId', config.smsEntityId);
      if (config.smsTemplateId) url.searchParams.set('dlttemplateid', config.smsTemplateId);
      const res = await fetch(url.toString(), { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) {
        return { sent: false, provider, error: `Could not send code right now (HTTP ${res.status}).` };
      }
      return { sent: true, provider };
    }

    if (provider === 'fast2sms') {
      if (!config.smsApiKey) {
        return { sent: false, provider, error: 'Fast2SMS API key is missing.' };
      }
      const res = await fetch('https://www.fast2sms.com/dev/bulkV2', {
        method: 'POST',
        headers: {
          authorization: config.smsApiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          route: 'otp',
          variables_values: code,
          numbers: mobile,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      const data = (await res.json().catch(() => null)) as {
        return?: boolean;
        status_code?: number;
        message?: string | string[];
      } | null;
      if (!res.ok || (data && data.return === false)) {
        const rawMsg = Array.isArray(data?.message) ? data.message.join(' ') : data?.message ?? '';
        const code = data?.status_code;
        let friendly = 'We could not send your verification code right now. Please try again or use Mobile + Password.';
        if (code === 996 || /website verification/i.test(rawMsg)) {
          friendly =
            'Verification texts are temporarily unavailable until sender verification is finished. Please try Mobile + Password for now.';
        } else if (code === 412 || /invalid.*auth|unauthorized|api key/i.test(rawMsg) || res.status === 401) {
          friendly =
            'Verification service is temporarily misconfigured. Please try Mobile + Password for now.';
        } else if (code === 999 || /insufficient|balance|wallet|credit/i.test(rawMsg)) {
          friendly =
            'Verification texts are temporarily paused. Please try Mobile + Password for now.';
        } else if (/invalid.*number|valid mobile/i.test(rawMsg)) {
          friendly = 'Please check your 10-digit mobile number and try again.';
        } else if (/spam|too many|limit|block/i.test(rawMsg)) {
          friendly = 'Too many code requests. Please wait a few minutes and try again.';
        }
        return { sent: false, provider, error: friendly };
      }
      return { sent: true, provider };
    }

    if (provider === 'smshorizon') {
      if (!config.smsApiKey || !config.smsUsername || !config.smsSenderId) {
        return { sent: false, provider, error: 'SmsHorizon credentials are incomplete.' };
      }
      const url = new URL('https://smshorizon.co.in/api/sendsms.php');
      url.searchParams.set('user', config.smsUsername);
      url.searchParams.set('apikey', config.smsApiKey);
      url.searchParams.set('mobile', mobile);
      url.searchParams.set('message', message);
      url.searchParams.set('senderid', config.smsSenderId);
      url.searchParams.set('type', 'txt');
      if (config.smsTemplateId) url.searchParams.set('tid', config.smsTemplateId);
      const res = await fetch(url.toString(), { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) {
        return { sent: false, provider, error: `Could not send code right now (HTTP ${res.status}).` };
      }
      return { sent: true, provider };
    }

    return { sent: false, provider: 'dev', error: 'Unsupported SMS provider configuration.' };
  } catch {
    return { sent: false, provider, error: 'Unable to send verification code right now. Please try again.' };
  }
}

export interface SendEmailOtpResult {
  sent: boolean;
  provider: 'dev' | 'resend' | 'brevo';
  devCode?: string;
  error?: string;
}

/**
 * Zero-DLT Email OTP dispatcher supporting Resend and Brevo free tiers via plain HTTPS fetch.
 * Falls back to local dev mode when EMAIL_PROVIDER is unset in non-production environments.
 */
export async function sendEmailOtp(email: string, code: string): Promise<SendEmailOtpResult> {
  const provider = config.emailProvider;
  const from = config.emailFrom || 'ShopWithUs <onboarding@resend.dev>';
  const subject = `${code} is your ShopWithUs verification code`;
  const text = `Your verification code is ${code}. It is valid for 10 minutes. For your security, do not share this code with anyone. - ShopWithUs`;

  if (!provider || provider === 'dev') {
    if (config.isProduction) {
      return {
        sent: false,
        provider: 'dev',
        error: 'Email verification is not configured yet. Please use Mobile + Password for now.',
      };
    }
    console.info(`[email-otp-dev] Verification code for ${email}: ${code}`);
    return { sent: true, provider: 'dev', devCode: code };
  }

  try {
    if (provider === 'resend') {
      if (!config.emailApiKey) {
        return { sent: false, provider, error: 'Email service is not configured yet.' };
      }
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.emailApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from,
          to: [email],
          subject,
          text,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        return {
          sent: false,
          provider,
          error: 'Could not send the verification email right now. Please try again.',
        };
      }
      return { sent: true, provider };
    }

    if (provider === 'brevo') {
      if (!config.emailApiKey) {
        return { sent: false, provider, error: 'Email service is not configured yet.' };
      }
      const res = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
          'api-key': config.emailApiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sender: { name: 'ShopWithUs', email: from.match(/<(.+)>/)?.[1] ?? from },
          to: [{ email }],
          subject,
          textContent: text,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        return {
          sent: false,
          provider,
          error: 'Could not send the verification email right now. Please try again.',
        };
      }
      return { sent: true, provider };
    }

    return { sent: false, provider: 'dev', error: 'Unsupported email provider configuration.' };
  } catch {
    return {
      sent: false,
      provider,
      error: 'Unable to send verification email right now. Please try again.',
    };
  }
}
