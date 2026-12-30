import { randomUUID } from 'node:crypto';
import { Container, CosmosClient, Database } from '@azure/cosmos';
import { DefaultAzureCredential } from '@azure/identity';
import {
  AuditLogEntry,
  CartDiffEntry,
  DraftCartItem,
  LocationItem,
  PermissionLevel,
  PROVIDER_META,
  ProviderConnection,
  ProviderId,
  RemoteCartSnapshot,
  SyncJob,
  SyncStatus,
  SyncStepEvent,
} from '@quicksync/shared';
import type { AppSessionRecord } from './authSession.js';
import type {
  AppUserRecord,
  DbStore,
  LocationInput,
  OAuthSessionRecord,
  OtpChallengeRecord,
  PublicPriceSnapshot,
  RefreshLockHandle,
  WipeResult,
} from './dbStore.js';

const PROVIDERS: ProviderId[] = ['zepto', 'instamart', 'blinkit'];
const PUBLIC_PRICE_TTL_SEC = 12 * 60 * 60; // 12 hours

function isConflictOrNotFound(err: unknown, code: 404 | 409 | 412): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && (err as { code?: number }).code === code;
}

function ttlSecondsFromIso(expiresAtIso: string, minSeconds = 60): number {
  const diffSec = Math.ceil((Date.parse(expiresAtIso) - Date.now()) / 1000);
  return Math.max(minSeconds, Number.isFinite(diffSec) ? diffSec : minSeconds);
}

function buildFullAddress(input: LocationInput): string | null {
  return (
    input.fullAddress?.trim() ||
    [
      input.flatDetails?.trim(),
      input.buildingName?.trim(),
      input.area.trim(),
      input.landmark?.trim() ? `Near ${input.landmark.trim()}` : '',
      input.city?.trim(),
      input.state?.trim(),
      input.pincode.trim(),
    ]
      .filter(Boolean)
      .join(', ') ||
    null
  );
}

interface UserDataDoc {
  id: string;
  user_id: string;
  type:
    | 'user'
    | 'provider_connection'
    | 'location'
    | 'draft_cart_item'
    | 'remote_cart_snapshot'
    | 'sync_job'
    | 'audit_log'
    | 'refresh_lock';
  ttl?: number;
  [key: string]: unknown;
}

interface SessionLookupDoc {
  id: string;
  user_id: string;
  created_at: string;
  expires_at: string;
  last_seen_at: string;
  ttl: number;
}

interface OAuthStateLookupDoc {
  id: string;
  user_id: string;
  provider: ProviderId;
  code_verifier_encrypted: string;
  redirect_uri: string;
  authorization_endpoint: string | null;
  token_endpoint: string | null;
  return_to: string | null;
  created_at: string;
  expires_at: string;
  ttl: number;
}

interface PublicPriceDoc {
  id: string;
  store_pincode: string;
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
  ttl: number;
}

export class CosmosDbStore implements DbStore {
  private readonly client: CosmosClient;
  private readonly databaseName: string;
  private database!: Database;
  private userData!: Container;
  private sessionsLookup!: Container;
  private oauthStateLookup!: Container;
  private publicPrices!: Container;
  private initialized = false;

  private readonly usesMasterKey: boolean;

  constructor(options: { endpoint: string; key?: string; databaseName: string }) {
    this.databaseName = options.databaseName;
    this.usesMasterKey = Boolean(options.key);
    this.client = options.key
      ? new CosmosClient({ endpoint: options.endpoint, key: options.key })
      : new CosmosClient({ endpoint: options.endpoint, aadCredentials: new DefaultAzureCredential() });
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    if (this.usesMasterKey) {
      const { database } = await this.client.databases.createIfNotExists({ id: this.databaseName });
      this.database = database;
      const [ud, sl, osl, pp] = await Promise.all([
        database.containers.createIfNotExists({
          id: 'user_data',
          partitionKey: { paths: ['/user_id'] },
          defaultTtl: -1,
        }),
        database.containers.createIfNotExists({
          id: 'sessions_lookup',
          partitionKey: { paths: ['/id'] },
          defaultTtl: -1,
        }),
        database.containers.createIfNotExists({
          id: 'oauth_state_lookup',
          partitionKey: { paths: ['/id'] },
          defaultTtl: 600,
        }),
        database.containers.createIfNotExists({
          id: 'public_price_snapshots',
          partitionKey: { paths: ['/store_pincode'] },
          defaultTtl: PUBLIC_PRICE_TTL_SEC,
        }),
      ]);
      this.userData = ud.container;
      this.sessionsLookup = sl.container;
      this.oauthStateLookup = osl.container;
      this.publicPrices = pp.container;
    } else {
      // With Managed Identity Data Contributor RBAC (least privilege), containers are provisioned by Bicep.
      this.database = this.client.database(this.databaseName);
      this.userData = this.database.container('user_data');
      this.sessionsLookup = this.database.container('sessions_lookup');
      this.oauthStateLookup = this.database.container('oauth_state_lookup');
      this.publicPrices = this.database.container('public_price_snapshots');
    }
    this.initialized = true;
  }

  async ping(): Promise<boolean> {
    try {
      await this.init();
      await this.userData.items.query('SELECT TOP 1 c.id FROM c').fetchAll();
      return true;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    this.client.dispose();
  }

  private async ensureDefaultConnections(userId: string): Promise<void> {
    const now = new Date().toISOString();
    for (const provider of PROVIDERS) {
      const id = `conn:${provider}`;
      try {
        await this.userData.items.create({
          id,
          user_id: userId,
          type: 'provider_connection',
          provider,
          status: 'disconnected',
          account_label: provider === 'blinkit' ? 'Deep-link handoff' : 'Not connected',
          read_permission: 'allow',
          cart_write_permission: 'ask',
          encrypted_credentials: null,
          expires_at: null,
          device_id: null,
          updated_at: now,
        });
      } catch (err) {
        if (!isConflictOrNotFound(err, 409)) throw err;
      }
    }
  }

  // ---- SessionStore ----

  async getSessionByHash(sessionIdHash: string): Promise<AppSessionRecord | null> {
    try {
      const { resource } = await this.sessionsLookup
        .item(sessionIdHash, sessionIdHash)
        .read<SessionLookupDoc>();
      if (!resource) return null;
      return {
        sessionIdHash: resource.id,
        userId: resource.user_id,
        createdAt: resource.created_at,
        expiresAt: resource.expires_at,
        lastSeenAt: resource.last_seen_at,
      };
    } catch (err) {
      if (isConflictOrNotFound(err, 404)) return null;
      throw err;
    }
  }

  async createGuestUserAndSession(
    userId: string,
    sessionIdHash: string,
    expiresAt: string,
  ): Promise<AppSessionRecord> {
    const now = new Date().toISOString();
    await this.userData.items.upsert({
      id: `user:${userId}`,
      user_id: userId,
      type: 'user',
      created_at: now,
      last_seen_at: now,
    });
    await this.ensureDefaultConnections(userId);
    return this.createSessionForUser(userId, sessionIdHash, expiresAt);
  }

  async createSessionForUser(
    userId: string,
    sessionIdHash: string,
    expiresAt: string,
  ): Promise<AppSessionRecord> {
    const now = new Date().toISOString();
    const doc: SessionLookupDoc = {
      id: sessionIdHash,
      user_id: userId,
      created_at: now,
      expires_at: expiresAt,
      last_seen_at: now,
      ttl: ttlSecondsFromIso(expiresAt),
    };
    await this.sessionsLookup.items.upsert(doc);
    return {
      sessionIdHash,
      userId,
      createdAt: now,
      expiresAt,
      lastSeenAt: now,
    };
  }

  async touchSession(sessionIdHash: string, userId: string, expiresAt: string): Promise<void> {
    const now = new Date().toISOString();
    try {
      const { resource } = await this.sessionsLookup
        .item(sessionIdHash, sessionIdHash)
        .read<SessionLookupDoc>();
      if (!resource || resource.user_id !== userId) return;
      await this.sessionsLookup.item(sessionIdHash, sessionIdHash).replace({
        ...resource,
        expires_at: expiresAt,
        last_seen_at: now,
        ttl: ttlSecondsFromIso(expiresAt),
      });
    } catch (err) {
      if (!isConflictOrNotFound(err, 404)) throw err;
    }
  }

  async deleteSessionByHash(sessionIdHash: string, userId: string): Promise<void> {
    try {
      const { resource } = await this.sessionsLookup
        .item(sessionIdHash, sessionIdHash)
        .read<SessionLookupDoc>();
      if (resource && resource.user_id === userId) {
        await this.sessionsLookup.item(sessionIdHash, sessionIdHash).delete();
      }
    } catch (err) {
      if (!isConflictOrNotFound(err, 404)) throw err;
    }
  }

  // ---- RefreshLockProvider ----

  async acquireRefreshLock(
    userId: string,
    provider: ProviderId,
    ttlMs: number,
  ): Promise<RefreshLockHandle | null> {
    const id = `lock:refresh:${provider}`;
    const token = randomUUID();
    const ttl = Math.max(1, Math.ceil(ttlMs / 1000));
    try {
      const { etag } = await this.userData.items.create({
        id,
        user_id: userId,
        type: 'refresh_lock',
        token,
        ttl,
        created_at: new Date().toISOString(),
      });
      return { token, etag };
    } catch (err) {
      if (isConflictOrNotFound(err, 409)) return null;
      throw err;
    }
  }

  async releaseRefreshLock(
    userId: string,
    provider: ProviderId,
    handle: RefreshLockHandle,
  ): Promise<void> {
    const id = `lock:refresh:${provider}`;
    try {
      await this.userData.item(id, userId).delete(
        handle.etag
          ? { accessCondition: { type: 'IfMatch', condition: handle.etag } }
          : undefined,
      );
    } catch (err) {
      if (!isConflictOrNotFound(err, 404) && !isConflictOrNotFound(err, 412)) {
        throw err;
      }
    }
  }

  // ---- App Users & OTP Challenges ----

  async getAppUserById(userId: string): Promise<AppUserRecord | null> {
    try {
      const id = `app_user:${userId}`;
      const { resource } = await this.sessionsLookup.item(id, id).read<Record<string, unknown>>();
      if (!resource || resource.type !== 'app_user') return null;
      return {
        id: String(resource.user_id),
        mobile: String(resource.mobile),
        fullName: String(resource.full_name),
        passwordHash: (resource.password_hash as string | null) ?? null,
        authMode: resource.auth_mode === 'otp' ? 'otp' : 'password',
        mobileVerified: Boolean(resource.mobile_verified),
        twoFactorEnabled: Boolean(resource.totp_enabled),
        totpEnabled: Boolean(resource.totp_enabled),
        totpSecretEncrypted: (resource.totp_secret_encrypted as string | null) ?? null,
        backupCodesJson: (resource.backup_codes_json as string | null) ?? null,
        failedLoginAttempts: Number(resource.failed_login_attempts ?? 0),
        lockedUntil: (resource.locked_until as string | null) ?? null,
        createdAt: String(resource.created_at),
        updatedAt: String(resource.updated_at),
      };
    } catch (err) {
      if (isConflictOrNotFound(err, 404)) return null;
      throw err;
    }
  }

  async getAppUserByMobile(mobile: string): Promise<AppUserRecord | null> {
    try {
      const lookupId = `mobile_lookup:${mobile}`;
      const { resource } = await this.sessionsLookup
        .item(lookupId, lookupId)
        .read<{ user_id?: string }>();
      if (!resource?.user_id) return null;
      return this.getAppUserById(resource.user_id);
    } catch (err) {
      if (isConflictOrNotFound(err, 404)) return null;
      throw err;
    }
  }

  async createAppUser(input: {
    id: string;
    mobile: string;
    fullName: string;
    passwordHash: string | null;
    authMode: 'password' | 'otp';
    mobileVerified: boolean;
  }): Promise<AppUserRecord> {
    const now = new Date().toISOString();
    await this.userData.items.upsert({
      id: `user:${input.id}`,
      user_id: input.id,
      type: 'user',
      display_label: input.fullName,
      created_at: now,
      last_seen_at: now,
    });
    await this.ensureDefaultConnections(input.id);

    const userDocId = `app_user:${input.id}`;
    await this.sessionsLookup.items.create({
      id: userDocId,
      type: 'app_user',
      user_id: input.id,
      mobile: input.mobile,
      full_name: input.fullName,
      password_hash: input.passwordHash,
      auth_mode: input.authMode,
      mobile_verified: input.mobileVerified,
      created_at: now,
      updated_at: now,
    });
    await this.sessionsLookup.items.create({
      id: `mobile_lookup:${input.mobile}`,
      type: 'mobile_lookup',
      user_id: input.id,
      created_at: now,
    });
    return {
      id: input.id,
      mobile: input.mobile,
      fullName: input.fullName,
      passwordHash: input.passwordHash,
      authMode: input.authMode,
      mobileVerified: input.mobileVerified,
      twoFactorEnabled: false,
      totpEnabled: false,
      totpSecretEncrypted: null,
      backupCodesJson: null,
      failedLoginAttempts: 0,
      lockedUntil: null,
      createdAt: now,
      updatedAt: now,
    };
  }

  async updateAppUser(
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
  ): Promise<AppUserRecord | null> {
    const id = `app_user:${userId}`;
    try {
      const { resource } = await this.sessionsLookup.item(id, id).read<Record<string, unknown>>();
      if (!resource || resource.type !== 'app_user') return null;
      const now = new Date().toISOString();
      const updated: Record<string, unknown> = {
        ...resource,
        full_name: updates.fullName ?? resource.full_name,
        password_hash:
          updates.passwordHash !== undefined ? updates.passwordHash : resource.password_hash,
        auth_mode: updates.authMode ?? resource.auth_mode,
        mobile_verified:
          updates.mobileVerified !== undefined ? updates.mobileVerified : resource.mobile_verified,
        totp_enabled:
          updates.totpEnabled !== undefined ? updates.totpEnabled : resource.totp_enabled ?? false,
        totp_secret_encrypted:
          updates.totpSecretEncrypted !== undefined
            ? updates.totpSecretEncrypted
            : resource.totp_secret_encrypted ?? null,
        backup_codes_json:
          updates.backupCodesJson !== undefined
            ? updates.backupCodesJson
            : resource.backup_codes_json ?? null,
        failed_login_attempts:
          updates.failedLoginAttempts !== undefined
            ? updates.failedLoginAttempts
            : resource.failed_login_attempts ?? 0,
        locked_until:
          updates.lockedUntil !== undefined ? updates.lockedUntil : resource.locked_until ?? null,
        updated_at: now,
      };
      await this.sessionsLookup.item(id, id).replace(updated);
      return {
        id: String(updated.user_id),
        mobile: String(updated.mobile),
        fullName: String(updated.full_name),
        passwordHash: (updated.password_hash as string | null) ?? null,
        authMode: updated.auth_mode === 'otp' ? 'otp' : 'password',
        mobileVerified: Boolean(updated.mobile_verified),
        twoFactorEnabled: Boolean(updated.totp_enabled),
        totpEnabled: Boolean(updated.totp_enabled),
        totpSecretEncrypted: (updated.totp_secret_encrypted as string | null) ?? null,
        backupCodesJson: (updated.backup_codes_json as string | null) ?? null,
        failedLoginAttempts: Number(updated.failed_login_attempts ?? 0),
        lockedUntil: (updated.locked_until as string | null) ?? null,
        createdAt: String(updated.created_at),
        updatedAt: now,
      };
    } catch (err) {
      if (isConflictOrNotFound(err, 404)) return null;
      throw err;
    }
  }

  async saveOtpChallenge(input: Omit<OtpChallengeRecord, 'consumedAt'>): Promise<OtpChallengeRecord> {
    const docId = `otp:${input.mobile}:${input.id}`;
    await this.sessionsLookup.items.create({
      id: docId,
      challenge_id: input.id,
      type: 'otp_challenge',
      mobile: input.mobile,
      purpose: input.purpose,
      full_name: input.fullName,
      code_hash: input.codeHash,
      attempts: input.attempts,
      max_attempts: input.maxAttempts,
      expires_at: input.expiresAt,
      created_at: input.createdAt,
      consumed_at: null,
      ttl: ttlSecondsFromIso(input.expiresAt, 300),
    });
    return { ...input, consumedAt: null };
  }

  async getLatestOtpChallenge(mobile: string): Promise<OtpChallengeRecord | null> {
    const { resources } = await this.sessionsLookup.items
      .query<Record<string, unknown>>({
        query:
          'SELECT TOP 1 * FROM c WHERE c.type = @type AND c.mobile = @mobile AND IS_NULL(c.consumed_at) ORDER BY c.created_at DESC',
        parameters: [
          { name: '@type', value: 'otp_challenge' },
          { name: '@mobile', value: mobile },
        ],
      })
      .fetchAll();
    const doc = resources[0];
    if (!doc) return null;
    return {
      id: String(doc.challenge_id ?? doc.id),
      mobile: String(doc.mobile),
      purpose: doc.purpose === 'signup' ? 'signup' : doc.purpose === 'reset' ? 'reset' : 'signin',
      fullName: (doc.full_name as string | null) ?? null,
      codeHash: String(doc.code_hash),
      attempts: Number(doc.attempts ?? 0),
      maxAttempts: Number(doc.max_attempts ?? 5),
      expiresAt: String(doc.expires_at),
      createdAt: String(doc.created_at),
      consumedAt: (doc.consumed_at as string | null) ?? null,
    };
  }

  async incrementOtpAttempts(id: string): Promise<number> {
    const { resources } = await this.sessionsLookup.items
      .query<Record<string, unknown>>({
        query: 'SELECT TOP 1 * FROM c WHERE c.type = @type AND c.challenge_id = @cid',
        parameters: [
          { name: '@type', value: 'otp_challenge' },
          { name: '@cid', value: id },
        ],
      })
      .fetchAll();
    const doc = resources[0];
    if (!doc) return 0;
    const next = Number(doc.attempts ?? 0) + 1;
    await this.sessionsLookup
      .item(String(doc.id), String(doc.id))
      .replace({ ...doc, attempts: next });
    return next;
  }

  async consumeOtpChallenge(id: string): Promise<void> {
    const { resources } = await this.sessionsLookup.items
      .query<Record<string, unknown>>({
        query: 'SELECT TOP 1 * FROM c WHERE c.type = @type AND c.challenge_id = @cid',
        parameters: [
          { name: '@type', value: 'otp_challenge' },
          { name: '@cid', value: id },
        ],
      })
      .fetchAll();
    const doc = resources[0];
    if (!doc) return;
    await this.sessionsLookup
      .item(String(doc.id), String(doc.id))
      .replace({ ...doc, consumed_at: new Date().toISOString() });
  }

  async countRecentOtpChallenges(mobile: string, sinceIso: string): Promise<number> {
    const { resources } = await this.sessionsLookup.items
      .query<number>({
        query:
          'SELECT VALUE COUNT(1) FROM c WHERE c.type = @type AND c.mobile = @mobile AND c.created_at >= @since',
        parameters: [
          { name: '@type', value: 'otp_challenge' },
          { name: '@mobile', value: mobile },
          { name: '@since', value: sinceIso },
        ],
      })
      .fetchAll();
    return Number(resources[0] ?? 0);
  }

  async rebindGuestLocationsToUser(
    guestUserId: string,
    targetUserId: string,
    mobile: string,
  ): Promise<number> {
    if (!guestUserId || !targetUserId || guestUserId === targetUserId) return 0;
    const normalized = mobile.replace(/\D/g, '').slice(-10);
    const guestLocs = await this.listLocations(guestUserId);
    let moved = 0;
    for (const loc of guestLocs) {
      const contact = (loc.contactNumber ?? '').replace(/\D/g, '').slice(-10);
      if (contact && contact !== normalized) continue;
      const doc: UserDataDoc = {
        id: loc.id,
        user_id: targetUserId,
        type: 'location',
        provider: loc.provider ?? 'zepto',
        label: loc.label,
        area: loc.area,
        pincode: loc.pincode,
        flat_details: loc.flatDetails ?? null,
        building_name: loc.buildingName ?? null,
        landmark: loc.landmark ?? null,
        city: loc.city ?? null,
        state: loc.state ?? null,
        full_address: loc.fullAddress ?? null,
        contact_name: loc.contactName ?? null,
        contact_number: loc.contactNumber ?? null,
        lat: loc.lat ?? null,
        lng: loc.lng ?? null,
        is_default: loc.isDefault ? 1 : 0,
        created_at: new Date().toISOString(),
      };
      await this.userData.items.upsert(doc);
      await this.userData.item(loc.id, guestUserId).delete().catch(() => {});
      moved += 1;
    }
    return moved;
  }

  // ---- Locations ----

  async listLocations(userId: string, provider?: ProviderId): Promise<LocationItem[]> {
    const { resources } = await this.userData.items
      .query<UserDataDoc>(
        {
          query: 'SELECT * FROM c WHERE c.user_id = @userId AND c.type = @type',
          parameters: [
            { name: '@userId', value: userId },
            { name: '@type', value: 'location' },
          ],
        },
        { partitionKey: userId },
      )
      .fetchAll();
    const filtered = provider
      ? resources.filter((doc) => ((doc.provider as ProviderId | undefined) ?? 'zepto') === provider)
      : resources;
    filtered.sort((a, b) => {
      const defDiff = Number(b.is_default ?? 0) - Number(a.is_default ?? 0);
      if (defDiff !== 0) return defDiff;
      return String(a.created_at ?? '').localeCompare(String(b.created_at ?? ''));
    });
    return filtered.map((doc) => this.mapLocation(doc));
  }

  async getDefaultLocation(userId: string, provider?: ProviderId): Promise<LocationItem | null> {
    const all = await this.listLocations(userId, provider);
    return all[0] ?? null;
  }

  async createLocation(userId: string, input: LocationInput): Promise<LocationItem> {
    const id = `loc-${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    const provider: ProviderId = input.provider ?? 'zepto';
    const makeDefault = Boolean(input.isDefault);
    if (makeDefault) {
      await this.clearDefaultFlagForLocations(userId, undefined, provider);
    }
    const doc: UserDataDoc = {
      id,
      user_id: userId,
      type: 'location',
      provider,
      label: input.label,
      area: input.area,
      pincode: input.pincode,
      flat_details: input.flatDetails?.trim() || null,
      building_name: input.buildingName?.trim() || null,
      landmark: input.landmark?.trim() || null,
      city: input.city?.trim() || null,
      state: input.state?.trim() || null,
      full_address: buildFullAddress(input),
      contact_name: input.contactName?.trim() || null,
      contact_number: input.contactNumber?.trim() || null,
      lat: input.lat ?? null,
      lng: input.lng ?? null,
      is_default: makeDefault ? 1 : 0,
      created_at: now,
    };
    await this.userData.items.create(doc);
    return this.mapLocation(doc);
  }

  async updateLocation(
    userId: string,
    id: string,
    input: LocationInput,
  ): Promise<LocationItem | null> {
    let existing: UserDataDoc | undefined;
    try {
      const res = await this.userData.item(id, userId).read<UserDataDoc>();
      existing = res.resource;
    } catch (err) {
      if (isConflictOrNotFound(err, 404)) return null;
      throw err;
    }
    if (!existing || existing.type !== 'location') return null;

    const provider: ProviderId = input.provider ?? ((existing.provider as ProviderId | undefined) ?? 'zepto');
    const nextDefault =
      input.isDefault !== undefined ? (input.isDefault ? 1 : 0) : Number(existing.is_default ?? 0);
    if (nextDefault === 1) {
      await this.clearDefaultFlagForLocations(userId, id, provider);
    }
    const updated: UserDataDoc = {
      ...existing,
      provider,
      label: input.label,
      area: input.area,
      pincode: input.pincode,
      flat_details: input.flatDetails?.trim() || null,
      building_name: input.buildingName?.trim() || null,
      landmark: input.landmark?.trim() || null,
      city: input.city?.trim() || null,
      state: input.state?.trim() || null,
      full_address: buildFullAddress(input),
      contact_name: input.contactName?.trim() || null,
      contact_number: input.contactNumber?.trim() || null,
      lat: input.lat ?? null,
      lng: input.lng ?? null,
      is_default: nextDefault,
    };
    await this.userData.item(id, userId).replace(updated);
    return this.mapLocation(updated);
  }

  async deleteLocation(userId: string, id: string): Promise<boolean> {
    let existing: UserDataDoc | undefined;
    try {
      const res = await this.userData.item(id, userId).read<UserDataDoc>();
      existing = res.resource;
    } catch (err) {
      if (isConflictOrNotFound(err, 404)) return false;
      throw err;
    }
    if (!existing || existing.type !== 'location') return false;
    const provider: ProviderId = (existing.provider as ProviderId | undefined) ?? 'zepto';
    await this.userData.item(id, userId).delete();
    if (Number(existing.is_default) === 1) {
      const remaining = await this.listLocations(userId, provider);
      if (remaining[0]) {
        await this.setDefaultLocation(userId, remaining[0].id, provider);
      }
    }
    return true;
  }

  async clearAllLocations(userId: string, provider?: ProviderId): Promise<number> {
    const items = await this.listLocations(userId, provider);
    for (const loc of items) {
      await this.userData.item(loc.id, userId).delete().catch(() => {});
    }
    return items.length;
  }

  async setDefaultLocation(userId: string, id: string, provider?: ProviderId): Promise<LocationItem | null> {
    let target: UserDataDoc | undefined;
    try {
      const res = await this.userData.item(id, userId).read<UserDataDoc>();
      target = res.resource;
    } catch (err) {
      if (isConflictOrNotFound(err, 404)) return null;
      throw err;
    }
    if (!target || target.type !== 'location') return null;
    const targetProvider: ProviderId = provider ?? ((target.provider as ProviderId | undefined) ?? 'zepto');
    await this.clearDefaultFlagForLocations(userId, id, targetProvider);
    const updated: UserDataDoc = { ...target, provider: targetProvider, is_default: 1 };
    await this.userData.item(id, userId).replace(updated);
    return this.mapLocation(updated);
  }

  private async clearDefaultFlagForLocations(
    userId: string,
    exceptId?: string,
    provider?: ProviderId,
  ): Promise<void> {
    const { resources } = await this.userData.items
      .query<UserDataDoc>(
        {
          query: 'SELECT * FROM c WHERE c.user_id = @userId AND c.type = @type AND c.is_default = 1',
          parameters: [
            { name: '@userId', value: userId },
            { name: '@type', value: 'location' },
          ],
        },
        { partitionKey: userId },
      )
      .fetchAll();
    for (const doc of resources) {
      if (exceptId && doc.id === exceptId) continue;
      if (provider && ((doc.provider as ProviderId | undefined) ?? 'zepto') !== provider) continue;
      await this.userData.item(doc.id, userId).replace({ ...doc, is_default: 0 });
    }
  }

  private mapLocation(doc: UserDataDoc): LocationItem {
    return {
      id: doc.id,
      provider: ((doc.provider as ProviderId | undefined) ?? 'zepto'),
      label: String(doc.label),
      area: String(doc.area),
      pincode: String(doc.pincode),
      flatDetails: (doc.flat_details as string | null) ?? null,
      buildingName: (doc.building_name as string | null) ?? null,
      landmark: (doc.landmark as string | null) ?? null,
      city: (doc.city as string | null) ?? null,
      state: (doc.state as string | null) ?? null,
      fullAddress: (doc.full_address as string | null) ?? null,
      contactName: (doc.contact_name as string | null) ?? null,
      contactNumber: (doc.contact_number as string | null) ?? null,
      lat: (doc.lat as number | null) ?? null,
      lng: (doc.lng as number | null) ?? null,
      isDefault: Number(doc.is_default) === 1,
    };
  }

  // ---- Provider Connections ----

  async listProviderConnections(userId: string): Promise<ProviderConnection[]> {
    await this.ensureDefaultConnections(userId);
    const { resources } = await this.userData.items
      .query<UserDataDoc>(
        {
          query: 'SELECT * FROM c WHERE c.user_id = @userId AND c.type = @type',
          parameters: [
            { name: '@userId', value: userId },
            { name: '@type', value: 'provider_connection' },
          ],
        },
        { partitionKey: userId },
      )
      .fetchAll();
    const byId = new Map(resources.map((r) => [r.provider as ProviderId, this.mapConnection(r)]));
    return PROVIDERS.map((p) => byId.get(p)!).filter(Boolean);
  }

  async getProviderConnection(userId: string, provider: ProviderId): Promise<ProviderConnection> {
    await this.ensureDefaultConnections(userId);
    const { resource } = await this.userData.item(`conn:${provider}`, userId).read<UserDataDoc>();
    if (!resource) {
      throw new Error(`Provider connection not found: ${provider}`);
    }
    return this.mapConnection(resource);
  }

  async updateProviderPermissions(
    userId: string,
    provider: ProviderId,
    updates: { readPermission?: PermissionLevel; cartWritePermission?: PermissionLevel },
  ): Promise<ProviderConnection> {
    await this.ensureDefaultConnections(userId);
    const { resource } = await this.userData.item(`conn:${provider}`, userId).read<UserDataDoc>();
    if (!resource) throw new Error(`Provider connection not found: ${provider}`);
    const updated: UserDataDoc = {
      ...resource,
      read_permission: updates.readPermission ?? resource.read_permission,
      cart_write_permission: updates.cartWritePermission ?? resource.cart_write_permission,
      updated_at: new Date().toISOString(),
    };
    await this.userData.item(`conn:${provider}`, userId).replace(updated);
    return this.mapConnection(updated);
  }

  async storeProviderEncryptedCredentials(
    userId: string,
    provider: ProviderId,
    encryptedCredentials: string,
    accountLabel: string,
    expiresAt: string | null = null,
  ): Promise<ProviderConnection> {
    await this.ensureDefaultConnections(userId);
    const { resource } = await this.userData.item(`conn:${provider}`, userId).read<UserDataDoc>();
    if (!resource) throw new Error(`Provider connection not found: ${provider}`);
    const updated: UserDataDoc = {
      ...resource,
      status: 'connected',
      account_label: accountLabel,
      encrypted_credentials: encryptedCredentials,
      expires_at: expiresAt,
      updated_at: new Date().toISOString(),
    };
    await this.userData.item(`conn:${provider}`, userId).replace(updated);
    return this.mapConnection(updated);
  }

  async revokeProviderCredentials(
    userId: string,
    provider: ProviderId,
    nextStatus: 'disconnected' = 'disconnected',
  ): Promise<ProviderConnection> {
    await this.ensureDefaultConnections(userId);
    const { resource } = await this.userData.item(`conn:${provider}`, userId).read<UserDataDoc>();
    if (!resource) throw new Error(`Provider connection not found: ${provider}`);
    const updated: UserDataDoc = {
      ...resource,
      status: nextStatus,
      account_label: provider === 'blinkit' ? 'Deep-link handoff' : 'Disconnected',
      encrypted_credentials: null,
      expires_at: null,
      updated_at: new Date().toISOString(),
    };
    await this.userData.item(`conn:${provider}`, userId).replace(updated);
    return this.mapConnection(updated);
  }

  async markProviderExpired(userId: string, provider: ProviderId): Promise<ProviderConnection> {
    await this.ensureDefaultConnections(userId);
    const { resource } = await this.userData.item(`conn:${provider}`, userId).read<UserDataDoc>();
    if (!resource) throw new Error(`Provider connection not found: ${provider}`);
    const prevLabel = resource.account_label as string | null;
    const preservedLabel =
      prevLabel && prevLabel !== 'Disconnected' ? prevLabel : 'Session expired';
    const updated: UserDataDoc = {
      ...resource,
      status: 'expired',
      account_label: preservedLabel,
      encrypted_credentials: null,
      expires_at: null,
      updated_at: new Date().toISOString(),
    };
    await this.userData.item(`conn:${provider}`, userId).replace(updated);
    return this.mapConnection(updated);
  }

  async getOrCreateProviderDeviceId(userId: string, provider: ProviderId): Promise<string> {
    await this.ensureDefaultConnections(userId);
    const { resource } = await this.userData.item(`conn:${provider}`, userId).read<UserDataDoc>();
    if (resource?.device_id) {
      return String(resource.device_id);
    }
    const deviceId = randomUUID();
    if (resource) {
      await this.userData
        .item(`conn:${provider}`, userId)
        .replace({ ...resource, device_id: deviceId });
    }
    return deviceId;
  }

  async getRawEncryptedCredentials(
    userId: string,
    provider: ProviderId,
  ): Promise<{
    status: 'connected' | 'disconnected' | 'expired';
    encryptedCredentials: string | null;
    expiresAt: string | null;
  } | null> {
    try {
      const { resource } = await this.userData.item(`conn:${provider}`, userId).read<UserDataDoc>();
      if (!resource) return null;
      return {
        status: resource.status as 'connected' | 'disconnected' | 'expired',
        encryptedCredentials: (resource.encrypted_credentials as string | null) ?? null,
        expiresAt: (resource.expires_at as string | null) ?? null,
      };
    } catch (err) {
      if (isConflictOrNotFound(err, 404)) return null;
      throw err;
    }
  }

  private mapConnection(doc: UserDataDoc): ProviderConnection {
    const provider = doc.provider as ProviderId;
    return {
      provider,
      meta: PROVIDER_META[provider],
      status: doc.status as 'connected' | 'disconnected' | 'expired',
      accountLabel: (doc.account_label as string | null) ?? null,
      readPermission: doc.read_permission as PermissionLevel,
      cartWritePermission: doc.cart_write_permission as PermissionLevel,
      hasStoredCredentials: Boolean(doc.encrypted_credentials),
      expiresAt: (doc.expires_at as string | null) ?? null,
      updatedAt: String(doc.updated_at),
    };
  }

  // ---- Draft Cart ----

  async listDraftCartItems(userId: string, provider?: ProviderId): Promise<DraftCartItem[]> {
    const query = provider
      ? 'SELECT * FROM c WHERE c.user_id = @userId AND c.type = @type AND c.provider = @provider'
      : 'SELECT * FROM c WHERE c.user_id = @userId AND c.type = @type';
    const parameters = [
      { name: '@userId', value: userId },
      { name: '@type', value: 'draft_cart_item' },
      ...(provider ? [{ name: '@provider', value: provider }] : []),
    ];
    const { resources } = await this.userData.items
      .query<UserDataDoc>({ query, parameters }, { partitionKey: userId })
      .fetchAll();
    resources.sort((a, b) => String(a.updated_at ?? '').localeCompare(String(b.updated_at ?? '')));
    return resources.map((doc) => ({
      id: doc.id,
      provider: doc.provider as ProviderId,
      externalSkuId: String(doc.externalSkuId),
      canonicalGroupId: String(doc.canonicalGroupId),
      name: String(doc.name),
      brand: String(doc.brand),
      packSize: String(doc.packSize),
      imageUrl: String(doc.imageUrl),
      qty: Number(doc.qty),
      snapshotPrice: Number(doc.snapshotPrice),
      mrp: Number(doc.mrp),
      maxPurchasableQty: (doc.maxPurchasableQty as number | null) ?? null,
      stockStatus: doc.stockStatus as DraftCartItem['stockStatus'],
      lowStockLabel: (doc.lowStockLabel as string | null) ?? null,
      deepLinkUrl: String(doc.deepLinkUrl),
      sourceType: doc.sourceType as DraftCartItem['sourceType'],
      etaMinutes: Number(doc.etaMinutes),
      externalMeta: (doc.externalMeta as DraftCartItem['externalMeta']) ?? null,
      updatedAt: String(doc.updated_at),
    }));
  }

  async upsertDraftCartItem(
    userId: string,
    item: Omit<DraftCartItem, 'id' | 'updatedAt'>,
  ): Promise<DraftCartItem | null> {
    const id = `ci:${item.provider}:${item.externalSkuId}`;
    if (item.qty <= 0) {
      await this.userData.item(id, userId).delete().catch((err) => {
        if (!isConflictOrNotFound(err, 404)) throw err;
      });
      return null;
    }
    const now = new Date().toISOString();
    const doc: UserDataDoc = {
      ...item,
      id,
      user_id: userId,
      type: 'draft_cart_item',
      updated_at: now,
    };
    await this.userData.items.upsert(doc);
    return {
      ...item,
      id,
      updatedAt: now,
    };
  }

  async clearDraftCart(userId: string, provider: ProviderId): Promise<number> {
    const items = await this.listDraftCartItems(userId, provider);
    for (const item of items) {
      await this.userData.item(item.id, userId).delete().catch(() => {});
    }
    return items.length;
  }

  // ---- Remote Cart Snapshots ----

  async getRemoteCartSnapshot(
    userId: string,
    provider: ProviderId,
  ): Promise<RemoteCartSnapshot | null> {
    try {
      const { resource } = await this.userData
        .item(`rcart:${provider}`, userId)
        .read<UserDataDoc>();
      if (!resource) return null;
      return resource.snapshot as RemoteCartSnapshot;
    } catch (err) {
      if (isConflictOrNotFound(err, 404)) return null;
      throw err;
    }
  }

  async saveRemoteCartSnapshot(userId: string, snapshot: RemoteCartSnapshot): Promise<void> {
    await this.userData.items.upsert({
      id: `rcart:${snapshot.provider}`,
      user_id: userId,
      type: 'remote_cart_snapshot',
      provider: snapshot.provider,
      snapshot,
    });
  }

  async clearRemoteCartSnapshot(userId: string, provider: ProviderId): Promise<number> {
    try {
      await this.userData.item(`rcart:${provider}`, userId).delete();
      return 1;
    } catch (err) {
      if (isConflictOrNotFound(err, 404)) return 0;
      throw err;
    }
  }

  // ---- Sync Jobs ----

  async createSyncJob(
    userId: string,
    params: {
      id: string;
      provider: ProviderId;
      status: SyncStatus;
      diff: CartDiffEntry[];
      steps: SyncStepEvent[];
      userApproved: boolean;
    },
  ): Promise<SyncJob> {
    const now = new Date().toISOString();
    const job: SyncJob = {
      id: params.id,
      provider: params.provider,
      status: params.status,
      diff: params.diff,
      steps: params.steps,
      remoteCart: null,
      userApproved: params.userApproved,
      startedAt: now,
      completedAt: null,
      errorMessage: null,
    };
    await this.userData.items.create({
      ...job,
      id: params.id,
      user_id: userId,
      type: 'sync_job',
    });
    return job;
  }

  async updateSyncJob(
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
  ): Promise<SyncJob | null> {
    const existing = await this.getSyncJob(userId, id);
    if (!existing) return null;
    const next: SyncJob = {
      ...existing,
      status: updates.status ?? existing.status,
      diff: updates.diff ?? existing.diff,
      steps: updates.steps ?? existing.steps,
      remoteCart: updates.remoteCart !== undefined ? updates.remoteCart : existing.remoteCart,
      completedAt: updates.completedAt !== undefined ? updates.completedAt : existing.completedAt,
      errorMessage: updates.errorMessage !== undefined ? updates.errorMessage : existing.errorMessage,
    };
    await this.userData.item(id, userId).replace({
      ...next,
      id,
      user_id: userId,
      type: 'sync_job',
    });
    return next;
  }

  async getSyncJob(userId: string, id: string): Promise<SyncJob | null> {
    try {
      const { resource } = await this.userData.item(id, userId).read<UserDataDoc>();
      if (!resource || resource.type !== 'sync_job') return null;
      return {
        id: resource.id,
        provider: resource.provider as ProviderId,
        status: resource.status as SyncStatus,
        diff: resource.diff as CartDiffEntry[],
        steps: resource.steps as SyncStepEvent[],
        remoteCart: (resource.remoteCart as RemoteCartSnapshot | null) ?? null,
        userApproved: Boolean(resource.userApproved),
        startedAt: String(resource.startedAt),
        completedAt: (resource.completedAt as string | null) ?? null,
        errorMessage: (resource.errorMessage as string | null) ?? null,
      };
    } catch (err) {
      if (isConflictOrNotFound(err, 404)) return null;
      throw err;
    }
  }

  // ---- Audit Logs ----

  async insertAuditLog(
    userId: string,
    entry: {
      provider: ProviderId | 'system';
      action: string;
      policyDecision: 'allowed' | 'prompted' | 'denied' | 'info';
      summary: string;
      details?: Record<string, unknown> | null;
    },
  ): Promise<AuditLogEntry> {
    const id = `aud-${randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();
    const record: AuditLogEntry = {
      id,
      provider: entry.provider,
      action: entry.action,
      policyDecision: entry.policyDecision,
      summary: entry.summary,
      details: entry.details ?? null,
      createdAt: now,
    };
    await this.userData.items.create({
      ...record,
      id,
      user_id: userId,
      type: 'audit_log',
    });
    return record;
  }

  async listAuditLogs(userId: string, limit = 50): Promise<AuditLogEntry[]> {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const { resources } = await this.userData.items
      .query<UserDataDoc>(
        {
          query: 'SELECT * FROM c WHERE c.user_id = @userId AND c.type = @type',
          parameters: [
            { name: '@userId', value: userId },
            { name: '@type', value: 'audit_log' },
          ],
        },
        { partitionKey: userId },
      )
      .fetchAll();
    resources.sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')));
    return resources.slice(0, safeLimit).map((doc) => ({
      id: doc.id,
      provider: doc.provider as ProviderId | 'system',
      action: String(doc.action),
      policyDecision: doc.policyDecision as AuditLogEntry['policyDecision'],
      summary: String(doc.summary),
      details: (doc.details as Record<string, unknown> | null) ?? null,
      createdAt: String(doc.createdAt),
    }));
  }

  // ---- OAuth 2.1 PKCE Sessions ----

  async saveOAuthSession(
    userId: string,
    input: Omit<OAuthSessionRecord, 'createdAt' | 'userId'>,
  ): Promise<OAuthSessionRecord> {
    const createdAt = new Date().toISOString();
    const doc: OAuthStateLookupDoc = {
      id: input.state,
      user_id: userId,
      provider: input.provider,
      code_verifier_encrypted: input.codeVerifierEncrypted,
      redirect_uri: input.redirectUri,
      authorization_endpoint: input.authorizationEndpoint,
      token_endpoint: input.tokenEndpoint,
      return_to: input.returnTo ?? null,
      created_at: createdAt,
      expires_at: input.expiresAt,
      ttl: ttlSecondsFromIso(input.expiresAt),
    };
    await this.oauthStateLookup.items.create(doc);
    return {
      ...input,
      userId,
      createdAt,
    };
  }

  async consumeOAuthSession(userId: string, state: string): Promise<OAuthSessionRecord | null> {
    try {
      const { resource, etag } = await this.oauthStateLookup
        .item(state, state)
        .read<OAuthStateLookupDoc>();
      if (!resource) return null;
      // RFC 9700 Login-CSRF protection: state must belong to the same user session.
      if (resource.user_id !== userId) {
        return null;
      }
      await this.oauthStateLookup.item(state, state).delete(
        etag ? { accessCondition: { type: 'IfMatch', condition: etag } } : undefined,
      );
      if (Date.parse(resource.expires_at) <= Date.now()) {
        return null;
      }
      return {
        state: resource.id,
        userId: resource.user_id,
        provider: resource.provider,
        codeVerifierEncrypted: resource.code_verifier_encrypted,
        redirectUri: resource.redirect_uri,
        authorizationEndpoint: resource.authorization_endpoint,
        tokenEndpoint: resource.token_endpoint,
        returnTo: resource.return_to ?? null,
        createdAt: resource.created_at,
        expiresAt: resource.expires_at,
      };
    } catch (err) {
      if (isConflictOrNotFound(err, 404) || isConflictOrNotFound(err, 412)) return null;
      throw err;
    }
  }

  // ---- Privacy Deletion ----

  async wipeAllUserData(userId: string): Promise<WipeResult> {
    const counts: WipeResult = {
      locations: 0,
      draftCartItems: 0,
      remoteSnapshots: 0,
      syncJobs: 0,
      oauthSessions: 0,
      auditLogs: 0,
      connectionsReset: 0,
      appSessions: 0,
    };

    const { resources } = await this.userData.items
      .query<UserDataDoc>(
        {
          query: 'SELECT c.id, c.type FROM c WHERE c.user_id = @userId',
          parameters: [{ name: '@userId', value: userId }],
        },
        { partitionKey: userId },
      )
      .fetchAll();

    for (const doc of resources) {
      if (doc.type === 'location') counts.locations += 1;
      else if (doc.type === 'draft_cart_item') counts.draftCartItems += 1;
      else if (doc.type === 'remote_cart_snapshot') counts.remoteSnapshots += 1;
      else if (doc.type === 'sync_job') counts.syncJobs += 1;
      else if (doc.type === 'audit_log') counts.auditLogs += 1;
      else if (doc.type === 'provider_connection') counts.connectionsReset += 1;
      await this.userData.item(doc.id, userId).delete().catch(() => {});
    }

    const { resources: sessions } = await this.sessionsLookup.items
      .query<SessionLookupDoc>({
        query: 'SELECT c.id FROM c WHERE c.user_id = @userId',
        parameters: [{ name: '@userId', value: userId }],
      })
      .fetchAll();
    for (const s of sessions) {
      counts.appSessions += 1;
      await this.sessionsLookup.item(s.id, s.id).delete().catch(() => {});
    }

    return counts;
  }

  // ---- Non-PII Public Pincode Price Cache ----

  async upsertPublicPriceSnapshots(
    provider: ProviderId,
    pincode: string,
    items: Array<Omit<PublicPriceSnapshot, 'provider' | 'pincode' | 'updatedAt'>>,
  ): Promise<void> {
    const cleanPincode = pincode.trim();
    if (!cleanPincode || items.length === 0) return;
    const storePincode = `${provider}:${cleanPincode}`;
    const now = new Date().toISOString();

    for (const item of items.slice(0, 100)) {
      const doc: PublicPriceDoc = {
        id: item.externalSkuId,
        store_pincode: storePincode,
        provider,
        pincode: cleanPincode,
        externalSkuId: item.externalSkuId,
        name: item.name,
        brand: item.brand,
        packSize: item.packSize,
        imageUrl: item.imageUrl,
        category: item.category,
        price: item.price,
        mrp: item.mrp,
        updatedAt: now,
        ttl: PUBLIC_PRICE_TTL_SEC,
      };
      await this.publicPrices.items.upsert(doc);
    }
  }

  async listPublicPriceSnapshots(
    provider: ProviderId,
    pincode: string,
  ): Promise<PublicPriceSnapshot[]> {
    const cleanPincode = pincode.trim();
    if (!cleanPincode) return [];
    const storePincode = `${provider}:${cleanPincode}`;
    const { resources } = await this.publicPrices.items
      .query<PublicPriceDoc>(
        {
          query: 'SELECT * FROM c WHERE c.store_pincode = @sp',
          parameters: [{ name: '@sp', value: storePincode }],
        },
        { partitionKey: storePincode },
      )
      .fetchAll();
    return resources.map((r) => ({
      provider: r.provider,
      pincode: r.pincode,
      externalSkuId: r.externalSkuId,
      name: r.name,
      brand: r.brand,
      packSize: r.packSize,
      imageUrl: r.imageUrl,
      category: r.category,
      price: r.price,
      mrp: r.mrp,
      updatedAt: r.updatedAt,
    }));
  }
}
