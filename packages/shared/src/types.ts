import { z } from 'zod';

export const BUY_AGAIN_CATEGORY = 'Buy Again' as const;

export const ZEPTO_CATEGORIES = [
  'Fruits & Vegetables',
  'Dairy, Bread & Eggs',
  'Atta, Rice, Oil & Dals',
  'Masala & Dry Fruits',
  'Breakfast & Instant Food',
  'Snacks & Munchies',
  'Cold Drinks & Juices',
  'Tea, Coffee & Health',
  'Bakery & Sweet Tooth',
  'Sauces & Spreads',
  'Cleaning & Household',
  'Personal Care & Bath',
  'Baby Care',
  'Frozen & Non-Veg',
] as const;

export const INSTAMART_CATEGORIES = [
  'Fresh Produce & Herbs',
  'Milk, Cheese & Bakery',
  'Grains, Pulses & Oils',
  'Spices, Nuts & Seeds',
  'Morning Cereals & Noodles',
  'Chips, Namkeen & Popcorn',
  'Sodas, Energy & Fruit Drinks',
  'Gourmet Coffee & Teas',
  'Chocolates, Mithai & Ice Cream',
  'Dips, Jams & Condiments',
  'Home Hygiene & Laundry',
  'Skin, Hair & Grooming',
  'Mom, Baby & Diapers',
  'Meats, Seafood & Frozen',
] as const;

export const CATALOG_CATEGORIES = ZEPTO_CATEGORIES;

export type ZeptoCategory = (typeof ZEPTO_CATEGORIES)[number];
export type InstamartCategory = (typeof INSTAMART_CATEGORIES)[number];
export type CatalogCategory = ZeptoCategory | InstamartCategory;

export const ProviderIdSchema = z.enum(['zepto', 'blinkit', 'instamart']);
export type ProviderId = z.infer<typeof ProviderIdSchema>;

export const PROVIDER_CATEGORIES: Record<ProviderId, readonly string[]> = {
  zepto: ZEPTO_CATEGORIES,
  instamart: INSTAMART_CATEGORIES,
  blinkit: ZEPTO_CATEGORIES,
};

export function getProviderCategories(provider: ProviderId): readonly string[] {
  return PROVIDER_CATEGORIES[provider] ?? ZEPTO_CATEGORIES;
}

export const SourceTypeSchema = z.enum([
  'live_mcp',
  'aggregator_api',
  'deep_link_only',
]);
export type SourceType = z.infer<typeof SourceTypeSchema>;

export const StockStatusSchema = z.enum(['in_stock', 'low_stock', 'out_of_stock']);
export type StockStatus = z.infer<typeof StockStatusSchema>;

export const PermissionLevelSchema = z.enum(['ask', 'allow', 'deny']);
export type PermissionLevel = z.infer<typeof PermissionLevelSchema>;

export const SyncStatusSchema = z.enum([
  'queued',
  'syncing',
  'verified',
  'conflict',
  'failed',
]);
export type SyncStatus = z.infer<typeof SyncStatusSchema>;

export interface ProviderMeta {
  id: ProviderId;
  name: string;
  shortName: string;
  tagline: string;
  primaryColor: string;
  accentBg: string;
  headerBg: string;
  headerText: string;
  supportsLiveMcpCartSync: boolean;
  mcpEndpoint: string | null;
  authMode: 'oauth_otp' | 'oauth_pkce' | 'api_key_or_deeplink';
  freeDeliveryThreshold: number;
  baseDeliveryFee: number;
  handlingFee: number;
  smallCartThreshold: number;
  smallCartFee: number;
  baseEtaMinutes: number;
}

export const PROVIDER_META: Record<ProviderId, ProviderMeta> = {
  blinkit: {
    id: 'blinkit',
    name: 'Blinkit',
    shortName: 'Blinkit',
    tagline: 'Deep-link handoff & optional read-only API',
    primaryColor: '#0C831F',
    accentBg: '#F7FFF9',
    headerBg: '#F8CB46',
    headerText: '#181818',
    supportsLiveMcpCartSync: false,
    mcpEndpoint: null,
    authMode: 'api_key_or_deeplink',
    freeDeliveryThreshold: 199,
    baseDeliveryFee: 25,
    handlingFee: 5,
    smallCartThreshold: 99,
    smallCartFee: 20,
    baseEtaMinutes: 8,
  },
  zepto: {
    id: 'zepto',
    name: 'Zepto',
    shortName: 'Zepto',
    tagline: 'Official MCP cart sync (OAuth + OTP)',
    primaryColor: '#F9105E',
    accentBg: '#FFF1F5',
    headerBg: '#F9105E',
    headerText: '#FFFFFF',
    supportsLiveMcpCartSync: true,
    mcpEndpoint: 'https://mcp.zepto.co.in/mcp',
    authMode: 'oauth_otp',
    freeDeliveryThreshold: 199,
    baseDeliveryFee: 29,
    handlingFee: 7,
    smallCartThreshold: 99,
    smallCartFee: 25,
    baseEtaMinutes: 10,
  },
  instamart: {
    id: 'instamart',
    name: 'Instamart',
    shortName: 'Instamart',
    tagline: 'Swiggy Instamart live cart sync (OAuth 2.1 PKCE)',
    primaryColor: '#FC8019',
    accentBg: '#FFF4EB',
    headerBg: '#FC8019',
    headerText: '#FFFFFF',
    supportsLiveMcpCartSync: true,
    mcpEndpoint: 'https://mcp.swiggy.com/im',
    authMode: 'oauth_pkce',
    freeDeliveryThreshold: 199,
    baseDeliveryFee: 29,
    handlingFee: 7,
    smallCartThreshold: 99,
    smallCartFee: 25,
    baseEtaMinutes: 12,
  },
};

export interface LocationItem {
  id: string;
  provider?: ProviderId;
  label: string;
  area: string;
  pincode: string;
  flatDetails?: string | null;
  buildingName?: string | null;
  landmark?: string | null;
  city?: string | null;
  state?: string | null;
  fullAddress?: string | null;
  contactName?: string | null;
  contactNumber?: string | null;
  lat: number | null;
  lng: number | null;
  isDefault: boolean;
}

export interface ExternalSkuMeta {
  productVariantId: string;
  storeProductId: string;
  cartProductId?: string | null;
  variantId?: string | null;
  pricePaisa?: number | null;
  mrpPaisa?: number | null;
  isAd?: boolean;
  availableQuantity?: number | null;
}

export interface ProductOffer {
  id: string;
  provider: ProviderId;
  externalSkuId: string;
  canonicalGroupId: string;
  name: string;
  brand: string;
  category: string;
  packSize: string;
  unitLabel: string;
  unitPrice: number;
  mrp: number;
  sellingPrice: number;
  discountPct: number;
  stockStatus: StockStatus;
  availableQty: number | null;
  maxPurchasableQty: number | null;
  lowStockLabel: string | null;
  etaMinutes: number;
  imageUrl: string;
  deepLinkUrl: string;
  sourceType: SourceType;
  priceSource?: 'live' | 'near_real' | 'reference';
  priceUpdatedAt?: string | null;
  fetchedAt: string;
  externalMeta?: ExternalSkuMeta | null;
}

export interface ProductGroup {
  canonicalGroupId: string;
  name: string;
  brand: string;
  category: string;
  packSize: string;
  imageUrl: string;
  offers: ProductOffer[];
  bestOffer: ProductOffer;
  unitPriceBest: { price: number; unitLabel: string };
}

export interface DraftCartItem {
  id: string;
  provider: ProviderId;
  externalSkuId: string;
  canonicalGroupId: string;
  name: string;
  brand: string;
  packSize: string;
  imageUrl: string;
  qty: number;
  snapshotPrice: number;
  mrp: number;
  maxPurchasableQty: number | null;
  stockStatus: StockStatus;
  lowStockLabel: string | null;
  deepLinkUrl: string;
  sourceType: SourceType;
  etaMinutes: number;
  updatedAt: string;
  externalMeta?: ExternalSkuMeta | null;
}

export interface BillBreakdown {
  itemTotal: number;
  mrpTotal: number;
  itemSavings: number;
  deliveryFee: number;
  freeDeliveryThreshold: number;
  amountToFreeDelivery: number;
  handlingFee: number;
  smallCartFee: number;
  gstEstimate: number;
  grandTotal: number;
}

export interface ProviderCartGroup {
  provider: ProviderId;
  meta: ProviderMeta;
  items: DraftCartItem[];
  bill: BillBreakdown;
  connectionStatus: 'connected' | 'disconnected' | 'expired';
  lastSyncedAt: string | null;
  remoteCartSnapshot: RemoteCartSnapshot | null;
}

export interface CartDiffEntry {
  externalSkuId: string;
  name: string;
  packSize: string;
  changeType: 'add' | 'update' | 'remove' | 'unchanged';
  previousQty: number;
  requestedQty: number;
  previousPrice: number | null;
  currentPrice: number;
  priceChanged: boolean;
}

export interface RemoteCartLineItem {
  externalSkuId: string;
  name: string;
  packSize: string;
  qty: number;
  requestedQty: number;
  unitPrice: number;
  mrp: number;
  lineTotal: number;
  cappedByStock: boolean;
  note: string | null;
  deepLinkUrl: string;
}

export interface RemoteCartSnapshot {
  provider: ProviderId;
  sourceType: SourceType;
  items: RemoteCartLineItem[];
  bill: BillBreakdown;
  etaMinutes: number;
  verifiedAt: string;
  checkoutUrl: string;
  warnings: string[];
}

export interface SyncJob {
  id: string;
  provider: ProviderId;
  status: SyncStatus;
  diff: CartDiffEntry[];
  steps: SyncStepEvent[];
  remoteCart: RemoteCartSnapshot | null;
  userApproved: boolean;
  startedAt: string;
  completedAt: string | null;
  errorMessage: string | null;
}

export interface SyncStepEvent {
  step: number;
  totalSteps: number;
  label: string;
  status: 'running' | 'done' | 'warning' | 'error';
  timestamp: string;
  detail?: string;
}

export interface ProviderConnection {
  provider: ProviderId;
  meta: ProviderMeta;
  status: 'connected' | 'disconnected' | 'expired';
  accountLabel: string | null;
  readPermission: PermissionLevel;
  cartWritePermission: PermissionLevel;
  hasStoredCredentials: boolean;
  hasRefreshToken?: boolean;
  expiresAt: string | null;
  updatedAt: string;
}

export interface AuditLogEntry {
  id: string;
  provider: ProviderId | 'system';
  action: string;
  policyDecision: 'allowed' | 'prompted' | 'denied' | 'info';
  summary: string;
  details: Record<string, unknown> | null;
  createdAt: string;
}

export const SetCartItemInputSchema = z.object({
  provider: ProviderIdSchema,
  externalSkuId: z.string().min(1),
  qty: z.number().int().min(0).max(99),
});
export type SetCartItemInput = z.infer<typeof SetCartItemInputSchema>;

export const TriggerSyncInputSchema = z.object({
  userApproved: z.boolean(),
  approvalTimestamp: z.string().optional(),
  note: z.string().max(240).optional(),
});
export type TriggerSyncInput = z.infer<typeof TriggerSyncInputSchema>;

export const CreateLocationInputSchema = z.object({
  provider: ProviderIdSchema.optional(),
  label: z.string().min(1).max(40),
  area: z.string().min(1).max(120),
  pincode: z.string().regex(/^\d{6}$/, 'Enter a valid 6-digit Indian pincode'),
  flatDetails: z.string().max(120).nullable().optional(),
  buildingName: z.string().max(120).nullable().optional(),
  landmark: z.string().max(120).nullable().optional(),
  city: z.string().max(60).nullable().optional(),
  state: z.string().max(60).nullable().optional(),
  fullAddress: z.string().max(320).nullable().optional(),
  contactName: z.string().max(80).nullable().optional(),
  contactNumber: z
    .string()
    .regex(/^(\+91)?[6-9]\d{9}$/, 'Enter a valid 10-digit Indian mobile number')
    .or(z.literal(''))
    .nullable()
    .optional(),
  lat: z.number().finite().nullable().optional(),
  lng: z.number().finite().nullable().optional(),
  isDefault: z.boolean().optional(),
});
export type CreateLocationInput = z.infer<typeof CreateLocationInputSchema>;

export const UpdateLocationInputSchema = CreateLocationInputSchema;
export type UpdateLocationInput = z.infer<typeof UpdateLocationInputSchema>;

export const UpdatePermissionsInputSchema = z.object({
  readPermission: PermissionLevelSchema.optional(),
  cartWritePermission: PermissionLevelSchema.optional(),
});
export type UpdatePermissionsInput = z.infer<typeof UpdatePermissionsInputSchema>;

export const ConnectApiKeyInputSchema = z.object({
  apiKey: z.string().min(6).max(256),
  accountLabel: z.string().min(1).max(60).optional(),
});
export type ConnectApiKeyInput = z.infer<typeof ConnectApiKeyInputSchema>;

// ---- Zepto Live MCP Checkout Types (HITL-gated) ----

export const ZeptoPaymentMethodIdSchema = z.enum(['COD', 'PAYMENT_LINK']);
export type ZeptoPaymentMethodId = z.infer<typeof ZeptoPaymentMethodIdSchema>;

export interface ZeptoPaymentMethodOption {
  id: ZeptoPaymentMethodId;
  toolName: 'create_order' | 'create_online_payment_order';
  label: string;
  description: string;
  available: boolean;
}

export interface ZeptoPaymentMethodsResponse {
  orderTotal: number | null;
  totalItems: number | null;
  methods: ZeptoPaymentMethodOption[];
  unavailableNotes: string[];
  rawSummary: string;
}

export interface ZeptoOrderResult {
  ok: boolean;
  paymentMethod: ZeptoPaymentMethodId;
  orderId: string | null;
  paymentUrl: string | null;
  message: string;
  scopeReauthRequired?: boolean;
  rawSummary?: string;
  cartReset?: boolean;
}

export interface ZeptoPaymentStatusResult {
  orderId: string;
  status: string;
  paid: boolean;
  message: string;
  cartReset?: boolean;
}

export const ZeptoCheckoutConfirmInputSchema = z.object({
  paymentMethod: ZeptoPaymentMethodIdSchema,
  userAddressId: z.string().min(1).optional(),
  userApproved: z.boolean(),
  confirmedTotal: z.number().positive(),
  approvalTimestamp: z.string().optional(),
});
export type ZeptoCheckoutConfirmInput = z.infer<typeof ZeptoCheckoutConfirmInputSchema>;

// ---- ShopWithUs Account Auth Types (Mobile + Password / Mobile + OTP) ----

export const AuthModeSchema = z.enum(['password', 'otp']);
export type AuthMode = z.infer<typeof AuthModeSchema>;

export interface AuthUser {
  id: string;
  mobile: string;
  fullName: string;
  authMode: AuthMode;
  mobileVerified: boolean;
  twoFactorEnabled?: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Shared validation regexes used identically on server (Zod) and client (inline validation). */
export const AUTH_REGEX = {
  /** 10-20 chars, starts with a letter, allows letters, spaces, dots, hyphens, and apostrophes. */
  fullName: /^[A-Za-z][A-Za-z\s.'-]{9,19}$/,
  /** 10-digit Indian mobile number starting with 6, 7, 8, or 9. */
  indianMobile: /^[6-9]\d{9}$/,
  /** Rejects dummy repeated-digit numbers like 9999999999. */
  repeatedDigits: /^(\d)\1{9}$/,
  /** Strong password: 8-128 chars, 1+ uppercase, 1+ lowercase, 1+ digit, 1+ special char, no spaces. */
  strongPassword: /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9\s])[^\s]{8,128}$/,
  /** Exact 6-digit numeric OTP / TOTP verification code. */
  otpCode: /^\d{6}$/,
  /** One-time 2FA recovery code (XXXX-XXXX hex). */
  recoveryCode: /^[A-Fa-f0-9]{4}-?[A-Fa-f0-9]{4}$/,
} as const;

const EmailField = z
  .string()
  .trim()
  .toLowerCase()
  .min(1, 'Email address is required.')
  .email('Enter a valid email address.');

const IndianMobileField = z
  .string()
  .trim()
  .min(1, 'Mobile number is required.')
  .transform((val) => {
    const digits = val.replace(/\D/g, '');
    if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
    if (digits.length === 11 && digits.startsWith('0')) return digits.slice(1);
    return digits;
  })
  .refine((val) => AUTH_REGEX.indianMobile.test(val), 'Enter a valid 10-digit Indian mobile number.')
  .refine(
    (val) => !AUTH_REGEX.repeatedDigits.test(val),
    'Enter a valid mobile number (cannot be all repeated digits).',
  );

const FullNameField = z
  .string()
  .trim()
  .min(10, 'Full name must be at least 10 characters.')
  .max(20, 'Full name must be 20 characters or fewer.')
  .refine(
    (val) => AUTH_REGEX.fullName.test(val),
    'Full name can only contain letters, spaces, dots, hyphens, or apostrophes.',
  );

const StrongPasswordField = z
  .string()
  .min(8, 'Password must be at least 8 characters.')
  .max(128, 'Password must be 128 characters or fewer.')
  .refine(
    (val) => AUTH_REGEX.strongPassword.test(val),
    'Password must have 8+ chars with uppercase, lowercase, number, special character, and no spaces.',
  );

export const SignupInputSchema = z
  .object({
    fullName: FullNameField,
    email: EmailField.optional(),
    mobile: IndianMobileField.optional(),
    password: StrongPasswordField,
    confirmPassword: z.string().min(1, 'Please confirm your password.').optional(),
  })
  .refine((data) => Boolean(data.email || data.mobile), {
    message: 'Email address is required.',
    path: ['email'],
  })
  .refine(
    (data) => data.confirmPassword === undefined || data.password === data.confirmPassword,
    { message: 'Passwords do not match.', path: ['confirmPassword'] },
  );
export type SignupInput = z.infer<typeof SignupInputSchema>;

export const LoginInputSchema = z
  .object({
    email: EmailField.optional(),
    mobile: IndianMobileField.optional(),
    password: z.string().min(1, 'Password is required.').max(128),
  })
  .refine((data) => Boolean(data.email || data.mobile), {
    message: 'Email address is required.',
    path: ['email'],
  });
export type LoginInput = z.infer<typeof LoginInputSchema>;

export const OtpSendInputSchema = z
  .object({
    mobile: IndianMobileField,
    fullName: z.string().trim().max(80).optional(),
    purpose: z.enum(['signup', 'signin']).default('signin'),
  })
  .superRefine((data, ctx) => {
    if (data.purpose === 'signup') {
      const check = FullNameField.safeParse(data.fullName ?? '');
      if (!check.success) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['fullName'],
          message: check.error.issues[0]?.message ?? 'Full name is required.',
        });
      }
    }
  });
export type OtpSendInput = z.infer<typeof OtpSendInputSchema>;

export const OtpVerifyInputSchema = z.object({
  mobile: IndianMobileField,
  code: z.string().trim().regex(AUTH_REGEX.otpCode, 'Enter the 6-digit verification code.'),
  fullName: z.string().trim().max(80).optional(),
  purpose: z.enum(['signup', 'signin']).default('signin'),
});
export type OtpVerifyInput = z.infer<typeof OtpVerifyInputSchema>;

export const TwoFactorEnableInputSchema = z.object({
  code: z.string().trim().regex(AUTH_REGEX.otpCode, 'Enter the 6-digit code from your authenticator app.'),
});
export type TwoFactorEnableInput = z.infer<typeof TwoFactorEnableInputSchema>;

export const TwoFactorVerifyInputSchema = z.object({
  pending2faToken: z.string().min(10, 'Missing verification session.'),
  code: z
    .string()
    .trim()
    .refine(
      (val) => AUTH_REGEX.otpCode.test(val) || AUTH_REGEX.recoveryCode.test(val),
      'Enter a 6-digit authenticator code or an 8-character recovery code.',
    ),
});
export type TwoFactorVerifyInput = z.infer<typeof TwoFactorVerifyInputSchema>;

export const TwoFactorDisableInputSchema = z.object({
  password: z.string().min(1, 'Current password is required.').max(128),
  code: z.string().trim().regex(AUTH_REGEX.otpCode, 'Enter the 6-digit code from your authenticator app.'),
});
export type TwoFactorDisableInput = z.infer<typeof TwoFactorDisableInputSchema>;

export const ForgotPasswordInputSchema = z
  .object({
    email: EmailField.optional(),
    mobile: IndianMobileField.optional(),
  })
  .refine((data) => Boolean(data.email || data.mobile), {
    message: 'Email address is required.',
    path: ['email'],
  });
export type ForgotPasswordInput = z.infer<typeof ForgotPasswordInputSchema>;

export const ResetPasswordInputSchema = z
  .object({
    email: EmailField.optional(),
    mobile: IndianMobileField.optional(),
    code: z.string().trim().regex(AUTH_REGEX.otpCode, 'Enter the 6-digit verification code.'),
    newPassword: StrongPasswordField,
    confirmPassword: z.string().min(1, 'Please confirm your new password.'),
  })
  .refine((data) => Boolean(data.email || data.mobile), {
    message: 'Email address is required.',
    path: ['email'],
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    message: 'Passwords do not match.',
    path: ['confirmPassword'],
  });
export type ResetPasswordInput = z.infer<typeof ResetPasswordInputSchema>;
