import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

/**
 * Loads key=value pairs from repo root `.env` or `apps/server/.env` without overriding
 * already-set environment variables (zero external dependencies).
 */
function loadDotEnvFiles(): void {
  const candidates = [
    join(__dirname, '..', '..', '..', '.env'),
    join(__dirname, '..', '.env'),
  ];
  for (const filePath of candidates) {
    if (!existsSync(filePath)) continue;
    const content = readFileSync(filePath, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eqIdx = line.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = line.slice(0, eqIdx).trim();
      if (!key || process.env[key] !== undefined) continue;
      let val = line.slice(eqIdx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      process.env[key] = val;
    }
  }
}

loadDotEnvFiles();

const BooleanFlagSchema = z
  .string()
  .optional()
  .transform((val) => {
    if (!val) return false;
    const normalized = val.trim().toLowerCase();
    return normalized === 'true' || normalized === '1' || normalized === 'yes';
  });

const OptionalTrimmedStringSchema = z
  .string()
  .optional()
  .transform((val) => {
    const trimmed = val?.trim();
    return trimmed ? trimmed : undefined;
  });

const RawEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  QUICKSYNC_VAULT_KEY: OptionalTrimmedStringSchema,
  QUICKSYNC_DB_PATH: OptionalTrimmedStringSchema,
  COSMOS_ENDPOINT: z.string().url().optional(),
  COSMOS_KEY: OptionalTrimmedStringSchema,
  COSMOS_DATABASE: z.string().trim().min(1).default('shopwithus'),
  CORS_ORIGINS: OptionalTrimmedStringSchema,
  PUBLIC_BASE_URL: z.string().url().default('http://localhost:3001'),
  SERVE_STATIC: BooleanFlagSchema,
  ZEPTO_MCP_URL: z.string().url().default('https://mcp.zepto.co.in/mcp'),
  ZEPTO_CLIENT_ID: OptionalTrimmedStringSchema,
  ZEPTO_REDIRECT_URI: z.string().url().optional(),
  INSTAMART_MCP_URL: z.string().url().default('https://mcp.swiggy.com/im'),
  INSTAMART_CHECKOUT_URL: z.string().url().default('https://www.swiggy.com/instamart'),
  INSTAMART_IMAGE_BASE_URL: z.string().url().optional(),
  INSTAMART_CLIENT_ID: OptionalTrimmedStringSchema,
  INSTAMART_REDIRECT_URI: z.string().url().optional(),
  INSTAMART_PORTAL_URL: z.string().url().optional(),
  OLA_MAPS_API_KEY: OptionalTrimmedStringSchema,
  MAPPLS_ACCESS_TOKEN: OptionalTrimmedStringSchema,
  SMS_PROVIDER: z
    .string()
    .optional()
    .transform((val) => (val?.trim().toLowerCase() || undefined))
    .pipe(z.enum(['dev', 'authkey', 'smsgatewayhub', 'smshorizon', 'fast2sms']).optional()),
  SMS_API_KEY: OptionalTrimmedStringSchema,
  SMS_USERNAME: OptionalTrimmedStringSchema,
  SMS_SENDER_ID: OptionalTrimmedStringSchema,
  SMS_TEMPLATE_ID: OptionalTrimmedStringSchema,
  SMS_ENTITY_ID: OptionalTrimmedStringSchema,
  EMAIL_PROVIDER: z
    .string()
    .optional()
    .transform((val) => (val?.trim().toLowerCase() || undefined))
    .pipe(z.enum(['dev', 'resend', 'brevo']).optional()),
  EMAIL_API_KEY: OptionalTrimmedStringSchema,
  EMAIL_FROM: OptionalTrimmedStringSchema,
  RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(10_000).default(120),
});

export interface AppConfig {
  nodeEnv: 'development' | 'production' | 'test';
  isProduction: boolean;
  isTest: boolean;
  port: number;
  vaultKeyConfigured: boolean;
  dbPath?: string;
  cosmosEndpoint?: string;
  cosmosKey?: string;
  cosmosDatabase: string;
  corsOrigins: string[];
  publicBaseUrl: string;
  publicBaseOrigin: string;
  serveStatic: boolean;
  zeptoMcpUrl: string;
  zeptoClientId?: string;
  zeptoRedirectUri?: string;
  instamartMcpUrl: string;
  instamartCheckoutUrl: string;
  instamartImageBaseUrl?: string;
  instamartClientId?: string;
  instamartRedirectUri?: string;
  instamartPortalUrl?: string;
  olaMapsApiKey?: string;
  mapplsAccessToken?: string;
  smsProvider?: 'dev' | 'authkey' | 'smsgatewayhub' | 'smshorizon' | 'fast2sms';
  smsApiKey?: string;
  smsUsername?: string;
  smsSenderId?: string;
  smsTemplateId?: string;
  smsEntityId?: string;
  emailProvider?: 'dev' | 'resend' | 'brevo';
  emailApiKey?: string;
  emailFrom?: string;
  rateLimitMax: number;
  rateLimitWindowMs: number;
}

const DEV_DEFAULT_CORS_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173'];

function normalizeOrigin(raw: string): string {
  const url = new URL(raw);
  return url.origin;
}

/**
 * Loads and validates server environment variables using Zod.
 * Fails fast in production if critical security settings are missing or weak.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = RawEnvSchema.safeParse(env);
  if (!parsed.success) {
    const formatted = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`[config] Invalid environment configuration: ${formatted}`);
  }

  const raw = parsed.data;
  const isProduction = raw.NODE_ENV === 'production';
  const isTest = raw.NODE_ENV === 'test';
  const publicBaseUrl = raw.PUBLIC_BASE_URL.replace(/\/+$/, '');
  const publicUrl = new URL(publicBaseUrl);

  // Strict fail-fast vault key check in production.
  if (isProduction) {
    if (!raw.QUICKSYNC_VAULT_KEY || raw.QUICKSYNC_VAULT_KEY.length < 32) {
      throw new Error(
        '[config] FATAL: QUICKSYNC_VAULT_KEY must be set and at least 32 characters long when NODE_ENV=production.',
      );
    }
    if (publicUrl.protocol !== 'https:') {
      throw new Error(
        '[config] FATAL: PUBLIC_BASE_URL must use https:// when NODE_ENV=production (required for OAuth 2.1 redirect URIs).',
      );
    }
  } else if (!raw.QUICKSYNC_VAULT_KEY && !isTest) {
    console.warn(
      '[config] WARNING: QUICKSYNC_VAULT_KEY is not set. Dev-only fallback encryption key will be used (never use in production).',
    );
  }

  // Parse CORS allowlist strictly.
  let corsOrigins: string[];
  if (raw.CORS_ORIGINS) {
    const entries = raw.CORS_ORIGINS.split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    if (entries.includes('*')) {
      if (isProduction) {
        throw new Error('[config] FATAL: Wildcard "*" is not allowed in CORS_ORIGINS when NODE_ENV=production.');
      }
      throw new Error('[config] Wildcard "*" is not allowed in CORS_ORIGINS; provide explicit origins.');
    }

    corsOrigins = Array.from(new Set(entries.map((entry) => normalizeOrigin(entry))));
  } else {
    corsOrigins = isProduction ? [publicUrl.origin] : [...DEV_DEFAULT_CORS_ORIGINS, publicUrl.origin];
  }

  return {
    nodeEnv: raw.NODE_ENV,
    isProduction,
    isTest,
    port: raw.PORT,
    vaultKeyConfigured: Boolean(raw.QUICKSYNC_VAULT_KEY),
    dbPath: raw.QUICKSYNC_DB_PATH,
    cosmosEndpoint: raw.COSMOS_ENDPOINT,
    cosmosKey: raw.COSMOS_KEY,
    cosmosDatabase: raw.COSMOS_DATABASE,
    corsOrigins: Array.from(new Set(corsOrigins)),
    publicBaseUrl,
    publicBaseOrigin: publicUrl.origin,
    serveStatic: raw.SERVE_STATIC,
    zeptoMcpUrl: raw.ZEPTO_MCP_URL,
    zeptoClientId: raw.ZEPTO_CLIENT_ID,
    zeptoRedirectUri: raw.ZEPTO_REDIRECT_URI,
    instamartMcpUrl: raw.INSTAMART_MCP_URL,
    instamartCheckoutUrl: raw.INSTAMART_CHECKOUT_URL,
    instamartImageBaseUrl: raw.INSTAMART_IMAGE_BASE_URL,
    instamartClientId: raw.INSTAMART_CLIENT_ID,
    instamartRedirectUri: raw.INSTAMART_REDIRECT_URI,
    instamartPortalUrl: raw.INSTAMART_PORTAL_URL,
    olaMapsApiKey: raw.OLA_MAPS_API_KEY,
    mapplsAccessToken: raw.MAPPLS_ACCESS_TOKEN,
    smsProvider: raw.SMS_PROVIDER,
    smsApiKey: raw.SMS_API_KEY,
    smsUsername: raw.SMS_USERNAME,
    smsSenderId: raw.SMS_SENDER_ID,
    smsTemplateId: raw.SMS_TEMPLATE_ID,
    smsEntityId: raw.SMS_ENTITY_ID,
    emailProvider: raw.EMAIL_PROVIDER,
    emailApiKey: raw.EMAIL_API_KEY,
    emailFrom: raw.EMAIL_FROM,
    rateLimitMax: raw.RATE_LIMIT_MAX,
    rateLimitWindowMs: 60_000,
  };
}

export const config: AppConfig = loadConfig();
