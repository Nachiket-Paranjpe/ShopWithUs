import { z } from 'zod';

export const BUY_AGAIN_CATEGORY = 'Buy Again' as const;

export const CATALOG_CATEGORIES = [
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

export type CatalogCategory = (typeof CATALOG_CATEGORIES)[number];

export const ProviderIdSchema = z.enum(['zepto', 'blinkit']);
export type ProviderId = z.infer<typeof ProviderIdSchema>;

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
};

export interface LocationItem {
  id: string;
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
