import type {
  AuditLogEntry,
  AuthUser,
  CartDiffEntry,
  DraftCartItem,
  LocationItem,
  PermissionLevel,
  ProviderConnection,
  ProviderId,
  RemoteCartSnapshot,
  SyncJob,
  SyncStatus,
  SyncStepEvent,
} from '@quicksync/shared';
import type { SessionStore } from './authSession.js';

export interface AppUserRecord extends AuthUser {
  passwordHash: string | null;
  totpEnabled: boolean;
  totpSecretEncrypted: string | null;
  backupCodesJson: string | null;
  failedLoginAttempts: number;
  lockedUntil: string | null;
}

export interface OtpChallengeRecord {
  id: string;
  mobile: string;
  purpose: 'signup' | 'signin' | 'reset';
  fullName: string | null;
  codeHash: string;
  attempts: number;
  maxAttempts: number;
  expiresAt: string;
  createdAt: string;
  consumedAt: string | null;
}

export interface LocationInput {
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
  lat?: number | null;
  lng?: number | null;
  isDefault?: boolean;
}

export interface OAuthSessionRecord {
  state: string;
  userId: string;
  provider: ProviderId;
  codeVerifierEncrypted: string;
  redirectUri: string;
  authorizationEndpoint: string | null;
  tokenEndpoint: string | null;
  returnTo?: string | null;
  createdAt: string;
  expiresAt: string;
}

export interface PublicPriceSnapshot {
  provider: ProviderId;
  pincode: string;
  externalSkuId: string;
  name: string;
  brand: string;
  packSize: string;
  imageUrl: string;
  category: string;
  price: number;
  mrp: number;
  updatedAt: string;
}

export interface WipeResult {
  locations: number;
  draftCartItems: number;
  remoteSnapshots: number;
  syncJobs: number;
  oauthSessions: number;
  auditLogs: number;
  connectionsReset: number;
  appSessions: number;
}

export interface RefreshLockHandle {
  token: string;
  etag?: string;
}

export interface RefreshLockProvider {
  acquireRefreshLock(
    userId: string,
    provider: ProviderId,
    ttlMs: number,
  ): Promise<RefreshLockHandle | null>;
  releaseRefreshLock(
    userId: string,
    provider: ProviderId,
    handle: RefreshLockHandle,
  ): Promise<void>;
}

/**
 * Multi-user persistence contract implemented by both Cosmos DB (Azure prod)
 * and SQLite (local dev / unit tests). Every user-owned operation requires `userId`.
 */
export interface DbStore extends SessionStore, RefreshLockProvider {
  init(): Promise<void>;
  ping(): Promise<boolean>;
  close(): Promise<void>;

  // ---- App Users & OTP Challenges ----
  getAppUserById(userId: string): Promise<AppUserRecord | null>;
  getAppUserByMobile(mobile: string): Promise<AppUserRecord | null>;
  createAppUser(input: {
    id: string;
    mobile: string;
    fullName: string;
    passwordHash: string | null;
    authMode: 'password' | 'otp';
    mobileVerified: boolean;
  }): Promise<AppUserRecord>;
  updateAppUser(
    userId: string,
    updates: {
      fullName?: string;
      passwordHash?: string | null;
      authMode?: 'password' | 'otp';
      mobileVerified?: boolean;
      totpEnabled?: boolean;
      totpSecretEncrypted?: string | null;
      backupCodesJson?: string | null;
      failedLoginAttempts?: number;
      lockedUntil?: string | null;
    },
  ): Promise<AppUserRecord | null>;
  saveOtpChallenge(input: Omit<OtpChallengeRecord, 'consumedAt'>): Promise<OtpChallengeRecord>;
  getLatestOtpChallenge(mobile: string): Promise<OtpChallengeRecord | null>;
  incrementOtpAttempts(id: string): Promise<number>;
  consumeOtpChallenge(id: string): Promise<void>;
  countRecentOtpChallenges(mobile: string, sinceIso: string): Promise<number>;
  rebindGuestLocationsToUser(guestUserId: string, targetUserId: string, mobile: string): Promise<number>;

  // ---- Locations ----
  listLocations(userId: string, provider?: ProviderId): Promise<LocationItem[]>;
  getDefaultLocation(userId: string, provider?: ProviderId): Promise<LocationItem | null>;
  createLocation(userId: string, input: LocationInput): Promise<LocationItem>;
  updateLocation(userId: string, id: string, input: LocationInput): Promise<LocationItem | null>;
  deleteLocation(userId: string, id: string): Promise<boolean>;
  clearAllLocations(userId: string, provider?: ProviderId): Promise<number>;
  setDefaultLocation(userId: string, id: string, provider?: ProviderId): Promise<LocationItem | null>;

  // ---- Provider Connections ----
  listProviderConnections(userId: string): Promise<ProviderConnection[]>;
  getProviderConnection(userId: string, provider: ProviderId): Promise<ProviderConnection>;
  updateProviderPermissions(
    userId: string,
    provider: ProviderId,
    updates: { readPermission?: PermissionLevel; cartWritePermission?: PermissionLevel },
  ): Promise<ProviderConnection>;
  storeProviderEncryptedCredentials(
    userId: string,
    provider: ProviderId,
    encryptedCredentials: string,
    accountLabel: string,
    expiresAt?: string | null,
  ): Promise<ProviderConnection>;
  revokeProviderCredentials(
    userId: string,
    provider: ProviderId,
    nextStatus?: 'disconnected',
  ): Promise<ProviderConnection>;
  markProviderExpired(userId: string, provider: ProviderId): Promise<ProviderConnection>;
  getOrCreateProviderDeviceId(userId: string, provider: ProviderId): Promise<string>;
  getRawEncryptedCredentials(
    userId: string,
    provider: ProviderId,
  ): Promise<{
    status: 'connected' | 'disconnected' | 'expired';
    encryptedCredentials: string | null;
    expiresAt: string | null;
  } | null>;

  // ---- Draft Cart ----
  listDraftCartItems(userId: string, provider?: ProviderId): Promise<DraftCartItem[]>;
  upsertDraftCartItem(
    userId: string,
    item: Omit<DraftCartItem, 'id' | 'updatedAt'>,
  ): Promise<DraftCartItem | null>;
  clearDraftCart(userId: string, provider: ProviderId): Promise<number>;

  // ---- Remote Cart Snapshots ----
  getRemoteCartSnapshot(userId: string, provider: ProviderId): Promise<RemoteCartSnapshot | null>;
  saveRemoteCartSnapshot(userId: string, snapshot: RemoteCartSnapshot): Promise<void>;
  clearRemoteCartSnapshot(userId: string, provider: ProviderId): Promise<number>;

  // ---- Sync Jobs ----
  createSyncJob(
    userId: string,
    params: {
      id: string;
      provider: ProviderId;
      status: SyncStatus;
      diff: CartDiffEntry[];
      steps: SyncStepEvent[];
      userApproved: boolean;
    },
  ): Promise<SyncJob>;
  updateSyncJob(
    userId: string,
    id: string,
    updates: {
      status?: SyncStatus;
      diff?: CartDiffEntry[];
      steps?: SyncStepEvent[];
      remoteCart?: RemoteCartSnapshot | null;
      completedAt?: string | null;
      errorMessage?: string | null;
    },
  ): Promise<SyncJob | null>;
  getSyncJob(userId: string, id: string): Promise<SyncJob | null>;

  // ---- Audit Logs ----
  insertAuditLog(
    userId: string,
    entry: {
      provider: ProviderId | 'system';
      action: string;
      policyDecision: 'allowed' | 'prompted' | 'denied' | 'info';
      summary: string;
      details?: Record<string, unknown> | null;
    },
  ): Promise<AuditLogEntry>;
  listAuditLogs(userId: string, limit?: number): Promise<AuditLogEntry[]>;

  // ---- OAuth 2.1 PKCE Sessions ----
  saveOAuthSession(
    userId: string,
    input: Omit<OAuthSessionRecord, 'createdAt' | 'userId'>,
  ): Promise<OAuthSessionRecord>;
  consumeOAuthSession(userId: string, state: string): Promise<OAuthSessionRecord | null>;

  // ---- Privacy Deletion ----
  wipeAllUserData(userId: string): Promise<WipeResult>;

  // ---- Non-PII Public Pincode Price Cache ----
  upsertPublicPriceSnapshots(
    provider: ProviderId,
    pincode: string,
    items: Array<Omit<PublicPriceSnapshot, 'provider' | 'pincode' | 'updatedAt'>>,
  ): Promise<void>;
  listPublicPriceSnapshots(
    provider: ProviderId,
    pincode: string,
  ): Promise<PublicPriceSnapshot[]>;
}
