import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import {
  AuditLogEntry,
  CartDiffEntry,
  DraftCartItem,
  ExternalSkuMeta,
  LocationItem,
  PermissionLevel,
  PROVIDER_META,
  ProviderConnection,
  ProviderId,
  RemoteCartSnapshot,
  SourceType,
  StockStatus,
  SyncJob,
  SyncStatus,
  SyncStepEvent,
} from '@quicksync/shared';
import type { AppSessionRecord } from './authSession.js';
import { config } from './config.js';
import { CosmosDbStore } from './db.cosmos.js';
import type {
  DbStore,
  LocationInput,
  OAuthSessionRecord,
  PublicPriceSnapshot,
  RefreshLockHandle,
  WipeResult,
} from './dbStore.js';

export type {
  DbStore,
  LocationInput,
  OAuthSessionRecord,
  PublicPriceSnapshot,
  RefreshLockHandle,
  RefreshLockProvider,
  WipeResult,
} from './dbStore.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DB_PATH = config.dbPath
  ? resolve(config.dbPath)
  : join(__dirname, '..', 'data', 'quicksync.sqlite');

const PROVIDERS: ProviderId[] = ['zepto', 'blinkit'];
const PUBLIC_PRICE_MAX_AGE_MS = 12 * 60 * 60 * 1000;

interface LocationRow {
  id: string;
  user_id: string;
  label: string;
  area: string;
  pincode: string;
  flat_details?: string | null;
  building_name?: string | null;
  landmark?: string | null;
  city?: string | null;
  state?: string | null;
  full_address?: string | null;
  contact_name?: string | null;
  contact_number?: string | null;
  lat: number | null;
  lng: number | null;
  is_default: number;
  created_at: string;
}

interface ConnectionRow {
  user_id: string;
  provider: ProviderId;
  status: 'connected' | 'disconnected' | 'expired';
  account_label: string | null;
  read_permission: PermissionLevel;
  cart_write_permission: PermissionLevel;
  encrypted_credentials: string | null;
  expires_at: string | null;
  device_id: string | null;
  updated_at: string;
}

interface DraftCartRow {
  id: string;
  user_id: string;
  provider: ProviderId;
  external_sku_id: string;
  canonical_group_id: string;
  name: string;
  brand: string;
  pack_size: string;
  image_url: string;
  qty: number;
  snapshot_price: number;
  mrp: number;
  max_purchasable_qty: number | null;
  stock_status: StockStatus;
  low_stock_label: string | null;
  deep_link_url: string;
  source_type: SourceType;
  eta_minutes: number;
  external_meta_json?: string | null;
  updated_at: string;
}

interface SyncJobRow {
  id: string;
  user_id: string;
  provider: ProviderId;
  status: SyncStatus;
  diff_json: string;
  steps_json: string;
  remote_cart_json: string | null;
  user_approved: number;
  started_at: string;
  completed_at: string | null;
  error_message: string | null;
}

interface AuditLogRow {
  id: string;
  user_id: string;
  provider: ProviderId | 'system';
  action: string;
  policy_decision: 'allowed' | 'prompted' | 'denied' | 'info';
  summary: string;
  details_json: string | null;
  created_at: string;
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

function mapLocation(row: LocationRow): LocationItem {
  return {
    id: row.id,
    label: row.label,
    area: row.area,
    pincode: row.pincode,
    flatDetails: row.flat_details ?? null,
    buildingName: row.building_name ?? null,
    landmark: row.landmark ?? null,
    city: row.city ?? null,
    state: row.state ?? null,
    fullAddress: row.full_address ?? null,
    contactName: row.contact_name ?? null,
    contactNumber: row.contact_number ?? null,
    lat: row.lat,
    lng: row.lng,
    isDefault: row.is_default === 1,
  };
}

function mapConnection(row: ConnectionRow): ProviderConnection {
  return {
    provider: row.provider,
    meta: PROVIDER_META[row.provider],
    status: row.status,
    accountLabel: row.account_label,
    readPermission: row.read_permission,
    cartWritePermission: row.cart_write_permission,
    hasStoredCredentials: Boolean(row.encrypted_credentials),
    expiresAt: row.expires_at,
    updatedAt: row.updated_at,
  };
}

function mapDraftCartItem(row: DraftCartRow): DraftCartItem {
  let externalMeta: ExternalSkuMeta | null = null;
  if (row.external_meta_json) {
    try {
      externalMeta = JSON.parse(row.external_meta_json) as ExternalSkuMeta;
    } catch {
      externalMeta = null;
    }
  }
  return {
    id: row.id,
    provider: row.provider,
    externalSkuId: row.external_sku_id,
    canonicalGroupId: row.canonical_group_id,
    name: row.name,
    brand: row.brand,
    packSize: row.pack_size,
    imageUrl: row.image_url,
    qty: row.qty,
    snapshotPrice: row.snapshot_price,
    mrp: row.mrp,
    maxPurchasableQty: row.max_purchasable_qty,
    stockStatus: row.stock_status,
    lowStockLabel: row.low_stock_label,
    deepLinkUrl: row.deep_link_url,
    sourceType: row.source_type,
    etaMinutes: row.eta_minutes,
    externalMeta,
    updatedAt: row.updated_at,
  };
}

function mapSyncJob(row: SyncJobRow): SyncJob {
  return {
    id: row.id,
    provider: row.provider,
    status: row.status,
    diff: JSON.parse(row.diff_json) as CartDiffEntry[],
    steps: JSON.parse(row.steps_json) as SyncStepEvent[],
    remoteCart: row.remote_cart_json ? (JSON.parse(row.remote_cart_json) as RemoteCartSnapshot) : null,
    userApproved: row.user_approved === 1,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    errorMessage: row.error_message,
  };
}

function mapAuditLog(row: AuditLogRow): AuditLogEntry {
  return {
    id: row.id,
    provider: row.provider,
    action: row.action,
    policyDecision: row.policy_decision,
    summary: row.summary,
    details: row.details_json ? (JSON.parse(row.details_json) as Record<string, unknown>) : null,
    createdAt: row.created_at,
  };
}

export class SqliteDbStore implements DbStore {
  private readonly sqlite: DatabaseSync;
  private initialized = false;

  constructor(private readonly dbPath: string = DB_PATH) {
    mkdirSync(dirname(this.dbPath), { recursive: true });
    this.sqlite = new DatabaseSync(this.dbPath);
    this.initSync();
  }

  private initSync(): void {
    if (this.initialized) return;
    this.sqlite.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;

      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        display_label TEXT,
        created_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS app_sessions (
        session_id_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS locations (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        label TEXT NOT NULL,
        area TEXT NOT NULL,
        pincode TEXT NOT NULL,
        flat_details TEXT,
        building_name TEXT,
        landmark TEXT,
        city TEXT,
        state TEXT,
        full_address TEXT,
        contact_name TEXT,
        contact_number TEXT,
        lat REAL,
        lng REAL,
        is_default INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS provider_connections (
        user_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'disconnected',
        account_label TEXT,
        read_permission TEXT NOT NULL DEFAULT 'allow',
        cart_write_permission TEXT NOT NULL DEFAULT 'ask',
        encrypted_credentials TEXT,
        expires_at TEXT,
        device_id TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (user_id, provider)
      );

      CREATE TABLE IF NOT EXISTS draft_cart_items (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        external_sku_id TEXT NOT NULL,
        canonical_group_id TEXT NOT NULL,
        name TEXT NOT NULL,
        brand TEXT NOT NULL,
        pack_size TEXT NOT NULL,
        image_url TEXT NOT NULL,
        qty INTEGER NOT NULL,
        snapshot_price REAL NOT NULL,
        mrp REAL NOT NULL,
        max_purchasable_qty INTEGER,
        stock_status TEXT NOT NULL,
        low_stock_label TEXT,
        deep_link_url TEXT NOT NULL,
        source_type TEXT NOT NULL,
        eta_minutes INTEGER NOT NULL,
        external_meta_json TEXT,
        updated_at TEXT NOT NULL,
        UNIQUE(user_id, provider, external_sku_id)
      );

      CREATE TABLE IF NOT EXISTS remote_cart_snapshots (
        user_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        source_type TEXT NOT NULL,
        snapshot_json TEXT NOT NULL,
        verified_at TEXT NOT NULL,
        PRIMARY KEY (user_id, provider)
      );

      CREATE TABLE IF NOT EXISTS sync_jobs (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        status TEXT NOT NULL,
        diff_json TEXT NOT NULL,
        steps_json TEXT NOT NULL,
        remote_cart_json TEXT,
        user_approved INTEGER NOT NULL DEFAULT 0,
        started_at TEXT NOT NULL,
        completed_at TEXT,
        error_message TEXT
      );

      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        action TEXT NOT NULL,
        policy_decision TEXT NOT NULL,
        summary TEXT NOT NULL,
        details_json TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS oauth_sessions (
        state TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        code_verifier_encrypted TEXT NOT NULL,
        redirect_uri TEXT NOT NULL,
        authorization_endpoint TEXT,
        token_endpoint TEXT,
        return_to TEXT,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS refresh_locks (
        lock_key TEXT PRIMARY KEY,
        token TEXT NOT NULL,
        expires_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS public_price_snapshots (
        provider TEXT NOT NULL,
        pincode TEXT NOT NULL,
        external_sku_id TEXT NOT NULL,
        name TEXT NOT NULL,
        brand TEXT NOT NULL,
        pack_size TEXT NOT NULL,
        image_url TEXT NOT NULL,
        category TEXT NOT NULL,
        price REAL NOT NULL,
        mrp REAL NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (provider, pincode, external_sku_id)
      );

      CREATE INDEX IF NOT EXISTS idx_app_sessions_user ON app_sessions(user_id);
      CREATE INDEX IF NOT EXISTS idx_locations_user ON locations(user_id, is_default DESC, created_at ASC);
      CREATE INDEX IF NOT EXISTS idx_draft_cart_user_provider ON draft_cart_items(user_id, provider);
      CREATE INDEX IF NOT EXISTS idx_sync_jobs_user_provider ON sync_jobs(user_id, provider, started_at DESC);
      CREATE INDEX IF NOT EXISTS idx_audit_logs_user_created ON audit_logs(user_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_oauth_sessions_expires ON oauth_sessions(expires_at);
    `);
    this.initialized = true;
  }

  async init(): Promise<void> {
    this.initSync();
  }

  async ping(): Promise<boolean> {
    try {
      this.sqlite.prepare('SELECT 1 AS ok').get();
      return true;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    this.sqlite.close();
  }

  private ensureUserConnectionsSync(userId: string): void {
    const now = new Date().toISOString();
    const stmt = this.sqlite.prepare(`
      INSERT OR IGNORE INTO provider_connections (
        user_id, provider, status, account_label, read_permission, cart_write_permission,
        encrypted_credentials, expires_at, updated_at
      ) VALUES (?, ?, 'disconnected', ?, 'allow', 'ask', NULL, NULL, ?)
    `);
    stmt.run(userId, 'blinkit', 'Deep-link handoff', now);
    stmt.run(userId, 'zepto', 'Not connected', now);
  }

  // ---- SessionStore ----

  async getSessionByHash(sessionIdHash: string): Promise<AppSessionRecord | null> {
    const row = this.sqlite
      .prepare('SELECT * FROM app_sessions WHERE session_id_hash = ?')
      .get(sessionIdHash) as
      | {
          session_id_hash: string;
          user_id: string;
          created_at: string;
          expires_at: string;
          last_seen_at: string;
        }
      | undefined;
    if (!row) return null;
    return {
      sessionIdHash: row.session_id_hash,
      userId: row.user_id,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      lastSeenAt: row.last_seen_at,
    };
  }

  async createGuestUserAndSession(
    userId: string,
    sessionIdHash: string,
    expiresAt: string,
  ): Promise<AppSessionRecord> {
    const now = new Date().toISOString();
    this.sqlite.exec('BEGIN IMMEDIATE');
    try {
      this.sqlite
        .prepare('INSERT OR IGNORE INTO users (id, display_label, created_at, last_seen_at) VALUES (?, NULL, ?, ?)')
        .run(userId, now, now);
      this.ensureUserConnectionsSync(userId);
      this.sqlite
        .prepare(
          'INSERT INTO app_sessions (session_id_hash, user_id, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?)',
        )
        .run(sessionIdHash, userId, now, expiresAt, now);
      this.sqlite.exec('COMMIT');
    } catch (err) {
      this.sqlite.exec('ROLLBACK');
      throw err;
    }
    return {
      sessionIdHash,
      userId,
      createdAt: now,
      expiresAt,
      lastSeenAt: now,
    };
  }

  async createSessionForUser(
    userId: string,
    sessionIdHash: string,
    expiresAt: string,
  ): Promise<AppSessionRecord> {
    const now = new Date().toISOString();
    this.sqlite
      .prepare(
        'INSERT INTO app_sessions (session_id_hash, user_id, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(sessionIdHash, userId, now, expiresAt, now);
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
    this.sqlite
      .prepare('UPDATE app_sessions SET expires_at = ?, last_seen_at = ? WHERE session_id_hash = ? AND user_id = ?')
      .run(expiresAt, now, sessionIdHash, userId);
    this.sqlite.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?').run(now, userId);
  }

  async deleteSessionByHash(sessionIdHash: string, userId: string): Promise<void> {
    this.sqlite
      .prepare('DELETE FROM app_sessions WHERE session_id_hash = ? AND user_id = ?')
      .run(sessionIdHash, userId);
  }

  // ---- RefreshLockProvider ----

  async acquireRefreshLock(
    userId: string,
    provider: ProviderId,
    ttlMs: number,
  ): Promise<RefreshLockHandle | null> {
    const lockKey = `${userId}:${provider}`;
    const token = randomUUID();
    const now = Date.now();
    const expiresAtMs = now + Math.max(1000, ttlMs);

    this.sqlite.exec('BEGIN IMMEDIATE');
    try {
      this.sqlite.prepare('DELETE FROM refresh_locks WHERE expires_at_ms <= ?').run(now);
      const existing = this.sqlite
        .prepare('SELECT token FROM refresh_locks WHERE lock_key = ?')
        .get(lockKey) as { token: string } | undefined;
      if (existing) {
        this.sqlite.exec('COMMIT');
        return null;
      }
      this.sqlite
        .prepare('INSERT INTO refresh_locks (lock_key, token, expires_at_ms) VALUES (?, ?, ?)')
        .run(lockKey, token, expiresAtMs);
      this.sqlite.exec('COMMIT');
      return { token };
    } catch (err) {
      this.sqlite.exec('ROLLBACK');
      throw err;
    }
  }

  async releaseRefreshLock(
    userId: string,
    provider: ProviderId,
    handle: RefreshLockHandle,
  ): Promise<void> {
    this.sqlite
      .prepare('DELETE FROM refresh_locks WHERE lock_key = ? AND token = ?')
      .run(`${userId}:${provider}`, handle.token);
  }

  // ---- Locations ----

  async listLocations(userId: string): Promise<LocationItem[]> {
    const rows = this.sqlite
      .prepare('SELECT * FROM locations WHERE user_id = ? ORDER BY is_default DESC, created_at ASC')
      .all(userId) as unknown as LocationRow[];
    return rows.map(mapLocation);
  }

  async getDefaultLocation(userId: string): Promise<LocationItem | null> {
    const row = this.sqlite
      .prepare('SELECT * FROM locations WHERE user_id = ? ORDER BY is_default DESC, created_at ASC LIMIT 1')
      .get(userId) as unknown as LocationRow | undefined;
    return row ? mapLocation(row) : null;
  }

  async createLocation(userId: string, input: LocationInput): Promise<LocationItem> {
    const id = `loc-${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    const makeDefault = Boolean(input.isDefault);
    const fullAddress = buildFullAddress(input);

    this.sqlite.exec('BEGIN IMMEDIATE');
    try {
      if (makeDefault) {
        this.sqlite.prepare('UPDATE locations SET is_default = 0 WHERE user_id = ?').run(userId);
      }
      this.sqlite
        .prepare(`
          INSERT INTO locations (
            id, user_id, label, area, pincode, flat_details, building_name, landmark,
            city, state, full_address, contact_name, contact_number,
            lat, lng, is_default, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          id,
          userId,
          input.label,
          input.area,
          input.pincode,
          input.flatDetails?.trim() || null,
          input.buildingName?.trim() || null,
          input.landmark?.trim() || null,
          input.city?.trim() || null,
          input.state?.trim() || null,
          fullAddress,
          input.contactName?.trim() || null,
          input.contactNumber?.trim() || null,
          input.lat ?? null,
          input.lng ?? null,
          makeDefault ? 1 : 0,
          now,
        );
      this.sqlite.exec('COMMIT');
    } catch (err) {
      this.sqlite.exec('ROLLBACK');
      throw err;
    }

    const row = this.sqlite
      .prepare('SELECT * FROM locations WHERE id = ? AND user_id = ?')
      .get(id, userId) as unknown as LocationRow;
    return mapLocation(row);
  }

  async updateLocation(
    userId: string,
    id: string,
    input: LocationInput,
  ): Promise<LocationItem | null> {
    const existing = this.sqlite
      .prepare('SELECT * FROM locations WHERE id = ? AND user_id = ?')
      .get(id, userId) as unknown as LocationRow | undefined;
    if (!existing) return null;

    const fullAddress = buildFullAddress(input);
    const nextDefault =
      input.isDefault !== undefined ? (input.isDefault ? 1 : 0) : existing.is_default;

    this.sqlite.exec('BEGIN IMMEDIATE');
    try {
      if (nextDefault === 1) {
        this.sqlite.prepare('UPDATE locations SET is_default = 0 WHERE user_id = ?').run(userId);
      }
      this.sqlite
        .prepare(`
          UPDATE locations
          SET label = ?, area = ?, pincode = ?, flat_details = ?, building_name = ?,
              landmark = ?, city = ?, state = ?, full_address = ?, contact_name = ?,
              contact_number = ?, lat = ?, lng = ?, is_default = ?
          WHERE id = ? AND user_id = ?
        `)
        .run(
          input.label,
          input.area,
          input.pincode,
          input.flatDetails?.trim() || null,
          input.buildingName?.trim() || null,
          input.landmark?.trim() || null,
          input.city?.trim() || null,
          input.state?.trim() || null,
          fullAddress,
          input.contactName?.trim() || null,
          input.contactNumber?.trim() || null,
          input.lat ?? null,
          input.lng ?? null,
          nextDefault,
          id,
          userId,
        );
      this.sqlite.exec('COMMIT');
    } catch (err) {
      this.sqlite.exec('ROLLBACK');
      throw err;
    }

    const row = this.sqlite
      .prepare('SELECT * FROM locations WHERE id = ? AND user_id = ?')
      .get(id, userId) as unknown as LocationRow;
    return mapLocation(row);
  }

  async deleteLocation(userId: string, id: string): Promise<boolean> {
    const existing = this.sqlite
      .prepare('SELECT id, is_default FROM locations WHERE id = ? AND user_id = ?')
      .get(id, userId) as { id: string; is_default: number } | undefined;
    if (!existing) return false;

    this.sqlite.exec('BEGIN IMMEDIATE');
    try {
      this.sqlite.prepare('DELETE FROM locations WHERE id = ? AND user_id = ?').run(id, userId);
      if (existing.is_default === 1) {
        const next = this.sqlite
          .prepare('SELECT id FROM locations WHERE user_id = ? ORDER BY created_at ASC LIMIT 1')
          .get(userId) as { id: string } | undefined;
        if (next) {
          this.sqlite
            .prepare('UPDATE locations SET is_default = 1 WHERE id = ? AND user_id = ?')
            .run(next.id, userId);
        }
      }
      this.sqlite.exec('COMMIT');
    } catch (err) {
      this.sqlite.exec('ROLLBACK');
      throw err;
    }
    return true;
  }

  async clearAllLocations(userId: string): Promise<number> {
    const result = this.sqlite.prepare('DELETE FROM locations WHERE user_id = ?').run(userId);
    return Number(result.changes ?? 0);
  }

  async setDefaultLocation(userId: string, id: string): Promise<LocationItem | null> {
    const existing = this.sqlite
      .prepare('SELECT * FROM locations WHERE id = ? AND user_id = ?')
      .get(id, userId) as unknown as LocationRow | undefined;
    if (!existing) return null;

    this.sqlite.exec('BEGIN IMMEDIATE');
    try {
      this.sqlite.prepare('UPDATE locations SET is_default = 0 WHERE user_id = ?').run(userId);
      this.sqlite
        .prepare('UPDATE locations SET is_default = 1 WHERE id = ? AND user_id = ?')
        .run(id, userId);
      this.sqlite.exec('COMMIT');
    } catch (err) {
      this.sqlite.exec('ROLLBACK');
      throw err;
    }

    const updated = this.sqlite
      .prepare('SELECT * FROM locations WHERE id = ? AND user_id = ?')
      .get(id, userId) as unknown as LocationRow;
    return mapLocation(updated);
  }

  // ---- Provider Connections ----

  async listProviderConnections(userId: string): Promise<ProviderConnection[]> {
    this.ensureUserConnectionsSync(userId);
    const rows = this.sqlite
      .prepare('SELECT * FROM provider_connections WHERE user_id = ?')
      .all(userId) as unknown as ConnectionRow[];
    const byId = new Map(rows.map((r) => [r.provider, mapConnection(r)]));
    return PROVIDERS.map((id) => byId.get(id)!).filter(Boolean);
  }

  async getProviderConnection(userId: string, provider: ProviderId): Promise<ProviderConnection> {
    this.ensureUserConnectionsSync(userId);
    const row = this.sqlite
      .prepare('SELECT * FROM provider_connections WHERE user_id = ? AND provider = ?')
      .get(userId, provider) as unknown as ConnectionRow | undefined;
    if (!row) {
      throw new Error(`Provider connection not found: ${provider}`);
    }
    return mapConnection(row);
  }

  async updateProviderPermissions(
    userId: string,
    provider: ProviderId,
    updates: { readPermission?: PermissionLevel; cartWritePermission?: PermissionLevel },
  ): Promise<ProviderConnection> {
    const existing = await this.getProviderConnection(userId, provider);
    const nextRead = updates.readPermission ?? existing.readPermission;
    const nextWrite = updates.cartWritePermission ?? existing.cartWritePermission;
    const now = new Date().toISOString();

    this.sqlite
      .prepare(`
        UPDATE provider_connections
        SET read_permission = ?, cart_write_permission = ?, updated_at = ?
        WHERE user_id = ? AND provider = ?
      `)
      .run(nextRead, nextWrite, now, userId, provider);

    return this.getProviderConnection(userId, provider);
  }

  async storeProviderEncryptedCredentials(
    userId: string,
    provider: ProviderId,
    encryptedCredentials: string,
    accountLabel: string,
    expiresAt: string | null = null,
  ): Promise<ProviderConnection> {
    this.ensureUserConnectionsSync(userId);
    const now = new Date().toISOString();
    this.sqlite
      .prepare(`
        UPDATE provider_connections
        SET status = 'connected',
            account_label = ?,
            encrypted_credentials = ?,
            expires_at = ?,
            updated_at = ?
        WHERE user_id = ? AND provider = ?
      `)
      .run(accountLabel, encryptedCredentials, expiresAt, now, userId, provider);

    return this.getProviderConnection(userId, provider);
  }

  async revokeProviderCredentials(
    userId: string,
    provider: ProviderId,
    nextStatus: 'disconnected' = 'disconnected',
  ): Promise<ProviderConnection> {
    this.ensureUserConnectionsSync(userId);
    const now = new Date().toISOString();
    const label = provider === 'blinkit' ? 'Deep-link handoff' : 'Disconnected';
    this.sqlite
      .prepare(`
        UPDATE provider_connections
        SET status = ?,
            account_label = ?,
            encrypted_credentials = NULL,
            expires_at = NULL,
            updated_at = ?
        WHERE user_id = ? AND provider = ?
      `)
      .run(nextStatus, label, now, userId, provider);

    return this.getProviderConnection(userId, provider);
  }

  async markProviderExpired(userId: string, provider: ProviderId): Promise<ProviderConnection> {
    const existing = await this.getProviderConnection(userId, provider);
    const now = new Date().toISOString();
    const preservedLabel =
      existing.accountLabel && existing.accountLabel !== 'Disconnected'
        ? existing.accountLabel
        : 'Session expired';

    this.sqlite
      .prepare(`
        UPDATE provider_connections
        SET status = 'expired',
            account_label = ?,
            encrypted_credentials = NULL,
            expires_at = NULL,
            updated_at = ?
        WHERE user_id = ? AND provider = ?
      `)
      .run(preservedLabel, now, userId, provider);

    return this.getProviderConnection(userId, provider);
  }

  async getOrCreateProviderDeviceId(userId: string, provider: ProviderId): Promise<string> {
    this.ensureUserConnectionsSync(userId);
    const row = this.sqlite
      .prepare('SELECT device_id FROM provider_connections WHERE user_id = ? AND provider = ?')
      .get(userId, provider) as { device_id: string | null } | undefined;
    if (row?.device_id) {
      return row.device_id;
    }
    const deviceId = randomUUID();
    this.sqlite
      .prepare('UPDATE provider_connections SET device_id = ? WHERE user_id = ? AND provider = ?')
      .run(deviceId, userId, provider);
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
    const row = this.sqlite
      .prepare(
        'SELECT status, encrypted_credentials, expires_at FROM provider_connections WHERE user_id = ? AND provider = ?',
      )
      .get(userId, provider) as
      | {
          status: 'connected' | 'disconnected' | 'expired';
          encrypted_credentials: string | null;
          expires_at: string | null;
        }
      | undefined;
    if (!row) return null;
    return {
      status: row.status,
      encryptedCredentials: row.encrypted_credentials,
      expiresAt: row.expires_at,
    };
  }

  // ---- Draft Cart ----

  async listDraftCartItems(userId: string, provider?: ProviderId): Promise<DraftCartItem[]> {
    if (provider) {
      const rows = this.sqlite
        .prepare('SELECT * FROM draft_cart_items WHERE user_id = ? AND provider = ? ORDER BY updated_at ASC')
        .all(userId, provider) as unknown as DraftCartRow[];
      return rows.map(mapDraftCartItem);
    }
    const rows = this.sqlite
      .prepare('SELECT * FROM draft_cart_items WHERE user_id = ? ORDER BY provider ASC, updated_at ASC')
      .all(userId) as unknown as DraftCartRow[];
    return rows.map(mapDraftCartItem);
  }

  async upsertDraftCartItem(
    userId: string,
    item: Omit<DraftCartItem, 'id' | 'updatedAt'>,
  ): Promise<DraftCartItem | null> {
    if (item.qty <= 0) {
      this.sqlite
        .prepare('DELETE FROM draft_cart_items WHERE user_id = ? AND provider = ? AND external_sku_id = ?')
        .run(userId, item.provider, item.externalSkuId);
      return null;
    }

    const now = new Date().toISOString();
    const existing = this.sqlite
      .prepare('SELECT id FROM draft_cart_items WHERE user_id = ? AND provider = ? AND external_sku_id = ?')
      .get(userId, item.provider, item.externalSkuId) as { id: string } | undefined;

    const id = existing?.id ?? `ci-${randomUUID().slice(0, 10)}`;

    this.sqlite
      .prepare(`
        INSERT INTO draft_cart_items (
          id, user_id, provider, external_sku_id, canonical_group_id, name, brand, pack_size,
          image_url, qty, snapshot_price, mrp, max_purchasable_qty, stock_status,
          low_stock_label, deep_link_url, source_type, eta_minutes, external_meta_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id, provider, external_sku_id) DO UPDATE SET
          canonical_group_id = excluded.canonical_group_id,
          name = excluded.name,
          brand = excluded.brand,
          pack_size = excluded.pack_size,
          image_url = excluded.image_url,
          qty = excluded.qty,
          snapshot_price = excluded.snapshot_price,
          mrp = excluded.mrp,
          max_purchasable_qty = excluded.max_purchasable_qty,
          stock_status = excluded.stock_status,
          low_stock_label = excluded.low_stock_label,
          deep_link_url = excluded.deep_link_url,
          source_type = excluded.source_type,
          eta_minutes = excluded.eta_minutes,
          external_meta_json = excluded.external_meta_json,
          updated_at = excluded.updated_at
      `)
      .run(
        id,
        userId,
        item.provider,
        item.externalSkuId,
        item.canonicalGroupId,
        item.name,
        item.brand,
        item.packSize,
        item.imageUrl,
        item.qty,
        item.snapshotPrice,
        item.mrp,
        item.maxPurchasableQty,
        item.stockStatus,
        item.lowStockLabel,
        item.deepLinkUrl,
        item.sourceType,
        item.etaMinutes,
        item.externalMeta ? JSON.stringify(item.externalMeta) : null,
        now,
      );

    const row = this.sqlite
      .prepare('SELECT * FROM draft_cart_items WHERE id = ? AND user_id = ?')
      .get(id, userId) as unknown as DraftCartRow;
    return mapDraftCartItem(row);
  }

  async clearDraftCart(userId: string, provider: ProviderId): Promise<number> {
    const result = this.sqlite
      .prepare('DELETE FROM draft_cart_items WHERE user_id = ? AND provider = ?')
      .run(userId, provider);
    return Number(result.changes ?? 0);
  }

  // ---- Remote Cart Snapshots ----

  async getRemoteCartSnapshot(
    userId: string,
    provider: ProviderId,
  ): Promise<RemoteCartSnapshot | null> {
    const row = this.sqlite
      .prepare('SELECT snapshot_json FROM remote_cart_snapshots WHERE user_id = ? AND provider = ?')
      .get(userId, provider) as { snapshot_json: string } | undefined;
    if (!row) return null;
    return JSON.parse(row.snapshot_json) as RemoteCartSnapshot;
  }

  async saveRemoteCartSnapshot(userId: string, snapshot: RemoteCartSnapshot): Promise<void> {
    this.sqlite
      .prepare(`
        INSERT INTO remote_cart_snapshots (user_id, provider, source_type, snapshot_json, verified_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(user_id, provider) DO UPDATE SET
          source_type = excluded.source_type,
          snapshot_json = excluded.snapshot_json,
          verified_at = excluded.verified_at
      `)
      .run(userId, snapshot.provider, snapshot.sourceType, JSON.stringify(snapshot), snapshot.verifiedAt);
  }

  async clearRemoteCartSnapshot(userId: string, provider: ProviderId): Promise<number> {
    const result = this.sqlite
      .prepare('DELETE FROM remote_cart_snapshots WHERE user_id = ? AND provider = ?')
      .run(userId, provider);
    return Number(result.changes ?? 0);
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
    this.sqlite
      .prepare(`
        INSERT INTO sync_jobs (
          id, user_id, provider, status, diff_json, steps_json, remote_cart_json,
          user_approved, started_at, completed_at, error_message
        ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, NULL)
      `)
      .run(
        params.id,
        userId,
        params.provider,
        params.status,
        JSON.stringify(params.diff),
        JSON.stringify(params.steps),
        params.userApproved ? 1 : 0,
        now,
      );
    return (await this.getSyncJob(userId, params.id))!;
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

    this.sqlite
      .prepare(`
        UPDATE sync_jobs
        SET status = ?,
            diff_json = ?,
            steps_json = ?,
            remote_cart_json = ?,
            completed_at = ?,
            error_message = ?
        WHERE id = ? AND user_id = ?
      `)
      .run(
        updates.status ?? existing.status,
        JSON.stringify(updates.diff ?? existing.diff),
        JSON.stringify(updates.steps ?? existing.steps),
        updates.remoteCart !== undefined
          ? updates.remoteCart
            ? JSON.stringify(updates.remoteCart)
            : null
          : existing.remoteCart
            ? JSON.stringify(existing.remoteCart)
            : null,
        updates.completedAt !== undefined ? updates.completedAt : existing.completedAt,
        updates.errorMessage !== undefined ? updates.errorMessage : existing.errorMessage,
        id,
        userId,
      );

    return this.getSyncJob(userId, id);
  }

  async getSyncJob(userId: string, id: string): Promise<SyncJob | null> {
    const row = this.sqlite
      .prepare('SELECT * FROM sync_jobs WHERE id = ? AND user_id = ?')
      .get(id, userId) as unknown as SyncJobRow | undefined;
    return row ? mapSyncJob(row) : null;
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
    this.sqlite
      .prepare(`
        INSERT INTO audit_logs (id, user_id, provider, action, policy_decision, summary, details_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        id,
        userId,
        entry.provider,
        entry.action,
        entry.policyDecision,
        entry.summary,
        entry.details ? JSON.stringify(entry.details) : null,
        now,
      );

    return {
      id,
      provider: entry.provider,
      action: entry.action,
      policyDecision: entry.policyDecision,
      summary: entry.summary,
      details: entry.details ?? null,
      createdAt: now,
    };
  }

  async listAuditLogs(userId: string, limit = 50): Promise<AuditLogEntry[]> {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const rows = this.sqlite
      .prepare('SELECT * FROM audit_logs WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?')
      .all(userId, safeLimit) as unknown as AuditLogRow[];
    return rows.map(mapAuditLog);
  }

  // ---- OAuth 2.1 PKCE Sessions ----

  async saveOAuthSession(
    userId: string,
    input: Omit<OAuthSessionRecord, 'createdAt' | 'userId'>,
  ): Promise<OAuthSessionRecord> {
    const now = new Date().toISOString();
    this.sqlite.prepare('DELETE FROM oauth_sessions WHERE expires_at <= ?').run(now);
    this.sqlite
      .prepare(`
        INSERT INTO oauth_sessions (
          state, user_id, provider, code_verifier_encrypted, redirect_uri,
          authorization_endpoint, token_endpoint, return_to, created_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        input.state,
        userId,
        input.provider,
        input.codeVerifierEncrypted,
        input.redirectUri,
        input.authorizationEndpoint,
        input.tokenEndpoint,
        input.returnTo ?? null,
        now,
        input.expiresAt,
      );
    return { ...input, userId, createdAt: now };
  }

  async consumeOAuthSession(userId: string, state: string): Promise<OAuthSessionRecord | null> {
    this.sqlite.exec('BEGIN IMMEDIATE');
    try {
      const row = this.sqlite
        .prepare('SELECT * FROM oauth_sessions WHERE state = ?')
        .get(state) as
        | {
            state: string;
            user_id: string;
            provider: ProviderId;
            code_verifier_encrypted: string;
            redirect_uri: string;
            authorization_endpoint: string | null;
            token_endpoint: string | null;
            return_to: string | null;
            created_at: string;
            expires_at: string;
          }
        | undefined;

      if (!row || row.user_id !== userId) {
        this.sqlite.exec('COMMIT');
        return null;
      }

      this.sqlite.prepare('DELETE FROM oauth_sessions WHERE state = ? AND user_id = ?').run(state, userId);
      this.sqlite.exec('COMMIT');

      if (Date.parse(row.expires_at) <= Date.now()) {
        return null;
      }

      return {
        state: row.state,
        userId: row.user_id,
        provider: row.provider,
        codeVerifierEncrypted: row.code_verifier_encrypted,
        redirectUri: row.redirect_uri,
        authorizationEndpoint: row.authorization_endpoint,
        tokenEndpoint: row.token_endpoint,
        returnTo: row.return_to ?? null,
        createdAt: row.created_at,
        expiresAt: row.expires_at,
      };
    } catch (err) {
      this.sqlite.exec('ROLLBACK');
      throw err;
    }
  }

  // ---- Privacy Deletion ----

  async wipeAllUserData(userId: string): Promise<WipeResult> {
    const now = new Date().toISOString();
    this.sqlite.exec('BEGIN IMMEDIATE');
    try {
      const locations = Number(
        this.sqlite.prepare('DELETE FROM locations WHERE user_id = ?').run(userId).changes ?? 0,
      );
      const draftCartItems = Number(
        this.sqlite.prepare('DELETE FROM draft_cart_items WHERE user_id = ?').run(userId).changes ?? 0,
      );
      const remoteSnapshots = Number(
        this.sqlite.prepare('DELETE FROM remote_cart_snapshots WHERE user_id = ?').run(userId).changes ?? 0,
      );
      const syncJobs = Number(
        this.sqlite.prepare('DELETE FROM sync_jobs WHERE user_id = ?').run(userId).changes ?? 0,
      );
      const oauthSessions = Number(
        this.sqlite.prepare('DELETE FROM oauth_sessions WHERE user_id = ?').run(userId).changes ?? 0,
      );
      const auditLogs = Number(
        this.sqlite.prepare('DELETE FROM audit_logs WHERE user_id = ?').run(userId).changes ?? 0,
      );
      const appSessions = Number(
        this.sqlite.prepare('DELETE FROM app_sessions WHERE user_id = ?').run(userId).changes ?? 0,
      );

      const resetStmt = this.sqlite.prepare(`
        UPDATE provider_connections
        SET status = 'disconnected',
            account_label = ?,
            read_permission = 'allow',
            cart_write_permission = 'ask',
            encrypted_credentials = NULL,
            expires_at = NULL,
            updated_at = ?
        WHERE user_id = ? AND provider = ?
      `);
      let connectionsReset = 0;
      connectionsReset += Number(resetStmt.run('Deep-link handoff', now, userId, 'blinkit').changes ?? 0);
      connectionsReset += Number(resetStmt.run('Disconnected', now, userId, 'zepto').changes ?? 0);

      this.sqlite.exec('COMMIT');
      return {
        locations,
        draftCartItems,
        remoteSnapshots,
        syncJobs,
        oauthSessions,
        auditLogs,
        connectionsReset,
        appSessions,
      };
    } catch (err) {
      this.sqlite.exec('ROLLBACK');
      throw err;
    }
  }

  // ---- Non-PII Public Pincode Price Cache ----

  async upsertPublicPriceSnapshots(
    provider: ProviderId,
    pincode: string,
    items: Array<Omit<PublicPriceSnapshot, 'provider' | 'pincode' | 'updatedAt'>>,
  ): Promise<void> {
    const cleanPincode = pincode.trim();
    if (!cleanPincode || items.length === 0) return;
    const now = new Date().toISOString();
    const stmt = this.sqlite.prepare(`
      INSERT INTO public_price_snapshots (
        provider, pincode, external_sku_id, name, brand, pack_size,
        image_url, category, price, mrp, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(provider, pincode, external_sku_id) DO UPDATE SET
        name = excluded.name,
        brand = excluded.brand,
        pack_size = excluded.pack_size,
        image_url = excluded.image_url,
        category = excluded.category,
        price = excluded.price,
        mrp = excluded.mrp,
        updated_at = excluded.updated_at
    `);
    for (const item of items.slice(0, 100)) {
      stmt.run(
        provider,
        cleanPincode,
        item.externalSkuId,
        item.name,
        item.brand,
        item.packSize,
        item.imageUrl,
        item.category,
        item.price,
        item.mrp,
        now,
      );
    }
  }

  async listPublicPriceSnapshots(
    provider: ProviderId,
    pincode: string,
  ): Promise<PublicPriceSnapshot[]> {
    const cleanPincode = pincode.trim();
    if (!cleanPincode) return [];
    const cutoffIso = new Date(Date.now() - PUBLIC_PRICE_MAX_AGE_MS).toISOString();
    const rows = this.sqlite
      .prepare(
        'SELECT * FROM public_price_snapshots WHERE provider = ? AND pincode = ? AND updated_at > ?',
      )
      .all(provider, cleanPincode, cutoffIso) as Array<{
      provider: ProviderId;
      pincode: string;
      external_sku_id: string;
      name: string;
      brand: string;
      pack_size: string;
      image_url: string;
      category: string;
      price: number;
      mrp: number;
      updated_at: string;
    }>;
    return rows.map((r) => ({
      provider: r.provider,
      pincode: r.pincode,
      externalSkuId: r.external_sku_id,
      name: r.name,
      brand: r.brand,
      packSize: r.pack_size,
      imageUrl: r.image_url,
      category: r.category,
      price: r.price,
      mrp: r.mrp,
      updatedAt: r.updated_at,
    }));
  }
}

export function getDatabasePath(): string {
  return DB_PATH;
}

export function createDbStore(): DbStore {
  if (config.cosmosEndpoint) {
    return new CosmosDbStore({
      endpoint: config.cosmosEndpoint,
      key: config.cosmosKey,
      databaseName: config.cosmosDatabase,
    });
  }
  return new SqliteDbStore(DB_PATH);
}

export const dbStore: DbStore = createDbStore();
