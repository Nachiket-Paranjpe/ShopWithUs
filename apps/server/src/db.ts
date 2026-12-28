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
import { config } from './config.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DB_PATH = config.dbPath
  ? resolve(config.dbPath)
  : join(__dirname, '..', 'data', 'quicksync.sqlite');

mkdirSync(dirname(DB_PATH), { recursive: true });

// Node.js built-in synchronous SQLite (DatabaseSync from `node:sqlite`).
export const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;

  CREATE TABLE IF NOT EXISTS locations (
    id TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    area TEXT NOT NULL,
    pincode TEXT NOT NULL,
    lat REAL,
    lng REAL,
    is_default INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS provider_connections (
    provider TEXT PRIMARY KEY,
    status TEXT NOT NULL DEFAULT 'disconnected',
    account_label TEXT,
    read_permission TEXT NOT NULL DEFAULT 'allow',
    cart_write_permission TEXT NOT NULL DEFAULT 'ask',
    encrypted_credentials TEXT,
    expires_at TEXT,
    device_id TEXT,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS draft_cart_items (
    id TEXT PRIMARY KEY,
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
    UNIQUE(provider, external_sku_id)
  );

  CREATE TABLE IF NOT EXISTS remote_cart_snapshots (
    provider TEXT PRIMARY KEY,
    source_type TEXT NOT NULL,
    snapshot_json TEXT NOT NULL,
    verified_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sync_jobs (
    id TEXT PRIMARY KEY,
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
    provider TEXT NOT NULL,
    action TEXT NOT NULL,
    policy_decision TEXT NOT NULL,
    summary TEXT NOT NULL,
    details_json TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS oauth_sessions (
    state TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    code_verifier_encrypted TEXT NOT NULL,
    redirect_uri TEXT NOT NULL,
    authorization_endpoint TEXT,
    token_endpoint TEXT,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_draft_cart_provider ON draft_cart_items(provider);
  CREATE INDEX IF NOT EXISTS idx_sync_jobs_provider ON sync_jobs(provider, started_at DESC);
  CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_oauth_sessions_expires ON oauth_sessions(expires_at);
`);

function ensureColumn(table: string, column: string, sqlDef: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${sqlDef}`);
  }
}

function runMigrations(): void {
  ensureColumn('provider_connections', 'device_id', 'TEXT');
  ensureColumn('draft_cart_items', 'external_meta_json', 'TEXT');
  ensureColumn('locations', 'flat_details', 'TEXT');
  ensureColumn('locations', 'building_name', 'TEXT');
  ensureColumn('locations', 'landmark', 'TEXT');
  ensureColumn('locations', 'city', 'TEXT');
  ensureColumn('locations', 'state', 'TEXT');
  ensureColumn('locations', 'full_address', 'TEXT');
  ensureColumn('locations', 'contact_name', 'TEXT');
  ensureColumn('locations', 'contact_number', 'TEXT');
  // Remove legacy Instamart records and migrate legacy 'demo' status to 'disconnected' (live Zepto tokens untouched).
  for (const table of [
    'provider_connections',
    'draft_cart_items',
    'remote_cart_snapshots',
    'sync_jobs',
    'oauth_sessions',
    'audit_logs',
  ]) {
    db.prepare(`DELETE FROM ${table} WHERE provider = 'instamart'`).run();
  }
  db.prepare(`UPDATE provider_connections SET status = 'disconnected' WHERE status = 'demo'`).run();
}

function seedDefaults(): void {
  const now = new Date().toISOString();

  const insertConn = db.prepare(`
    INSERT OR IGNORE INTO provider_connections (
      provider, status, account_label, read_permission, cart_write_permission,
      encrypted_credentials, expires_at, updated_at
    ) VALUES (?, 'disconnected', ?, 'allow', 'ask', NULL, NULL, ?)
  `);
  insertConn.run('blinkit', 'Deep-link handoff', now);
  insertConn.run('zepto', 'Not connected', now);

  const auditCountRow = db.prepare('SELECT COUNT(*) AS count FROM audit_logs').get() as { count: number };
  if (auditCountRow.count === 0) {
    insertAuditLog({
      provider: 'system',
      action: 'server.initialized',
      policyDecision: 'info',
      summary: 'ShopWithUs initialized with AES-256-GCM vault & live Zepto MCP adapter',
      details: { providers: ['zepto', 'blinkit'], readPermission: 'allow', cartWritePermission: 'ask' },
    });
  }
}

runMigrations();
seedDefaults();

// ---- Row Mappers ----

interface LocationRow {
  id: string;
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

interface ConnectionRow {
  provider: ProviderId;
  status: 'connected' | 'disconnected' | 'expired';
  account_label: string | null;
  read_permission: PermissionLevel;
  cart_write_permission: PermissionLevel;
  encrypted_credentials: string | null;
  expires_at: string | null;
  updated_at: string;
}

function mapConnection(row: ConnectionRow): ProviderConnection {
  // Never return encrypted_credentials (or decrypted secrets) to clients.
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

interface DraftCartRow {
  id: string;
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

interface SyncJobRow {
  id: string;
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

interface AuditLogRow {
  id: string;
  provider: ProviderId | 'system';
  action: string;
  policy_decision: 'allowed' | 'prompted' | 'denied' | 'info';
  summary: string;
  details_json: string | null;
  created_at: string;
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

// ---- Locations ----

export function listLocations(): LocationItem[] {
  const rows = db
    .prepare('SELECT * FROM locations ORDER BY is_default DESC, created_at ASC')
    .all() as unknown as LocationRow[];
  return rows.map(mapLocation);
}

export function getDefaultLocation(): LocationItem | null {
  const row = db
    .prepare('SELECT * FROM locations ORDER BY is_default DESC, created_at ASC LIMIT 1')
    .get() as unknown as LocationRow | undefined;
  return row ? mapLocation(row) : null;
}

export function deleteLocation(id: string): boolean {
  const existing = db
    .prepare('SELECT id, is_default FROM locations WHERE id = ?')
    .get(id) as { id: string; is_default: number } | undefined;
  if (!existing) return false;

  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('DELETE FROM locations WHERE id = ?').run(id);
    if (existing.is_default === 1) {
      const next = db
        .prepare('SELECT id FROM locations ORDER BY created_at ASC LIMIT 1')
        .get() as { id: string } | undefined;
      if (next) {
        db.prepare('UPDATE locations SET is_default = 1 WHERE id = ?').run(next.id);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return true;
}

export function clearAllLocations(): number {
  const result = db.prepare('DELETE FROM locations').run();
  return Number(result.changes ?? 0);
}

export function createLocation(input: {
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
}): LocationItem {
  const id = `loc-${randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();
  const makeDefault = Boolean(input.isDefault);
  const fullAddress =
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
      .join(', ');

  db.exec('BEGIN IMMEDIATE');
  try {
    if (makeDefault) {
      db.prepare('UPDATE locations SET is_default = 0').run();
    }
    db.prepare(`
      INSERT INTO locations (
        id, label, area, pincode, flat_details, building_name, landmark,
        city, state, full_address, contact_name, contact_number,
        lat, lng, is_default, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      input.label,
      input.area,
      input.pincode,
      input.flatDetails?.trim() || null,
      input.buildingName?.trim() || null,
      input.landmark?.trim() || null,
      input.city?.trim() || null,
      input.state?.trim() || null,
      fullAddress || null,
      input.contactName?.trim() || null,
      input.contactNumber?.trim() || null,
      input.lat ?? null,
      input.lng ?? null,
      makeDefault ? 1 : 0,
      now,
    );
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const row = db.prepare('SELECT * FROM locations WHERE id = ?').get(id) as unknown as LocationRow;
  return mapLocation(row);
}

export function updateLocation(
  id: string,
  input: {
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
  },
): LocationItem | null {
  const existing = db
    .prepare('SELECT * FROM locations WHERE id = ?')
    .get(id) as unknown as LocationRow | undefined;
  if (!existing) return null;

  const fullAddress =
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
      .join(', ');

  const nextDefault =
    input.isDefault !== undefined ? (input.isDefault ? 1 : 0) : existing.is_default;

  db.exec('BEGIN IMMEDIATE');
  try {
    if (nextDefault === 1) {
      db.prepare('UPDATE locations SET is_default = 0').run();
    }
    db.prepare(`
      UPDATE locations
      SET label = ?,
          area = ?,
          pincode = ?,
          flat_details = ?,
          building_name = ?,
          landmark = ?,
          city = ?,
          state = ?,
          full_address = ?,
          contact_name = ?,
          contact_number = ?,
          lat = ?,
          lng = ?,
          is_default = ?
      WHERE id = ?
    `).run(
      input.label,
      input.area,
      input.pincode,
      input.flatDetails?.trim() || null,
      input.buildingName?.trim() || null,
      input.landmark?.trim() || null,
      input.city?.trim() || null,
      input.state?.trim() || null,
      fullAddress || null,
      input.contactName?.trim() || null,
      input.contactNumber?.trim() || null,
      input.lat ?? null,
      input.lng ?? null,
      nextDefault,
      id,
    );
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const row = db.prepare('SELECT * FROM locations WHERE id = ?').get(id) as unknown as LocationRow;
  return mapLocation(row);
}

export function setDefaultLocation(id: string): LocationItem | null {
  const existing = db.prepare('SELECT * FROM locations WHERE id = ?').get(id) as unknown as LocationRow | undefined;
  if (!existing) return null;

  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('UPDATE locations SET is_default = 0').run();
    db.prepare('UPDATE locations SET is_default = 1 WHERE id = ?').run(id);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const updated = db.prepare('SELECT * FROM locations WHERE id = ?').get(id) as unknown as LocationRow;
  return mapLocation(updated);
}

// ---- Provider Connections ----

export function listProviderConnections(): ProviderConnection[] {
  const order: ProviderId[] = ['zepto', 'blinkit'];
  const rows = db.prepare('SELECT * FROM provider_connections').all() as unknown as ConnectionRow[];
  const byId = new Map(rows.map((r) => [r.provider, mapConnection(r)]));
  return order.map((id) => byId.get(id)!).filter(Boolean);
}

export function getProviderConnection(provider: ProviderId): ProviderConnection {
  const row = db
    .prepare('SELECT * FROM provider_connections WHERE provider = ?')
    .get(provider) as unknown as ConnectionRow | undefined;
  if (!row) {
    throw new Error(`Provider connection not found: ${provider}`);
  }
  return mapConnection(row);
}

export function updateProviderPermissions(
  provider: ProviderId,
  updates: { readPermission?: PermissionLevel; cartWritePermission?: PermissionLevel },
): ProviderConnection {
  const existing = getProviderConnection(provider);
  const nextRead = updates.readPermission ?? existing.readPermission;
  const nextWrite = updates.cartWritePermission ?? existing.cartWritePermission;
  const now = new Date().toISOString();

  db.prepare(`
    UPDATE provider_connections
    SET read_permission = ?, cart_write_permission = ?, updated_at = ?
    WHERE provider = ?
  `).run(nextRead, nextWrite, now, provider);

  return getProviderConnection(provider);
}

export function storeProviderEncryptedCredentials(
  provider: ProviderId,
  encryptedCredentials: string,
  accountLabel: string,
  expiresAt: string | null = null,
): ProviderConnection {
  const now = new Date().toISOString();
  db.prepare(`
    UPDATE provider_connections
    SET status = 'connected',
        account_label = ?,
        encrypted_credentials = ?,
        expires_at = ?,
        updated_at = ?
    WHERE provider = ?
  `).run(accountLabel, encryptedCredentials, expiresAt, now, provider);

  return getProviderConnection(provider);
}

export function revokeProviderCredentials(
  provider: ProviderId,
  nextStatus: 'disconnected' = 'disconnected',
): ProviderConnection {
  const now = new Date().toISOString();
  const label = provider === 'blinkit' ? 'Deep-link handoff' : 'Disconnected';

  db.prepare(`
    UPDATE provider_connections
    SET status = ?,
        account_label = ?,
        encrypted_credentials = NULL,
        expires_at = NULL,
        updated_at = ?
    WHERE provider = ?
  `).run(nextStatus, label, now, provider);

  return getProviderConnection(provider);
}

/**
 * Marks a connected provider as expired when its OAuth refresh token is rejected/revoked.
 * Wipes encrypted credentials while keeping any masked mobile label for re-auth UX.
 */
export function markProviderExpired(provider: ProviderId): ProviderConnection {
  const existing = getProviderConnection(provider);
  const now = new Date().toISOString();
  const preservedLabel =
    existing.accountLabel && existing.accountLabel !== 'Disconnected'
      ? existing.accountLabel
      : 'Session expired';

  db.prepare(`
    UPDATE provider_connections
    SET status = 'expired',
        account_label = ?,
        encrypted_credentials = NULL,
        expires_at = NULL,
        updated_at = ?
    WHERE provider = ?
  `).run(preservedLabel, now, provider);

  return getProviderConnection(provider);
}

// ---- Draft Cart ----

export function listDraftCartItems(provider?: ProviderId): DraftCartItem[] {
  if (provider) {
    const rows = db
      .prepare('SELECT * FROM draft_cart_items WHERE provider = ? ORDER BY updated_at ASC')
      .all(provider) as unknown as DraftCartRow[];
    return rows.map(mapDraftCartItem);
  }
  const rows = db
    .prepare('SELECT * FROM draft_cart_items ORDER BY provider ASC, updated_at ASC')
    .all() as unknown as DraftCartRow[];
  return rows.map(mapDraftCartItem);
}

export function upsertDraftCartItem(item: Omit<DraftCartItem, 'id' | 'updatedAt'>): DraftCartItem | null {
  if (item.qty <= 0) {
    db.prepare('DELETE FROM draft_cart_items WHERE provider = ? AND external_sku_id = ?').run(
      item.provider,
      item.externalSkuId,
    );
    return null;
  }

  const now = new Date().toISOString();
  const existing = db
    .prepare('SELECT id FROM draft_cart_items WHERE provider = ? AND external_sku_id = ?')
    .get(item.provider, item.externalSkuId) as { id: string } | undefined;

  const id = existing?.id ?? `ci-${randomUUID().slice(0, 10)}`;

  db.prepare(`
    INSERT INTO draft_cart_items (
      id, provider, external_sku_id, canonical_group_id, name, brand, pack_size,
      image_url, qty, snapshot_price, mrp, max_purchasable_qty, stock_status,
      low_stock_label, deep_link_url, source_type, eta_minutes, external_meta_json, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(provider, external_sku_id) DO UPDATE SET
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
  `).run(
    id,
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

  const row = db
    .prepare('SELECT * FROM draft_cart_items WHERE id = ?')
    .get(id) as unknown as DraftCartRow;
  return mapDraftCartItem(row);
}

export function clearDraftCart(provider: ProviderId): number {
  const result = db.prepare('DELETE FROM draft_cart_items WHERE provider = ?').run(provider);
  return Number(result.changes ?? 0);
}

// ---- Remote Cart Snapshots ----

export function getRemoteCartSnapshot(provider: ProviderId): RemoteCartSnapshot | null {
  const row = db
    .prepare('SELECT snapshot_json FROM remote_cart_snapshots WHERE provider = ?')
    .get(provider) as { snapshot_json: string } | undefined;
  if (!row) return null;
  return JSON.parse(row.snapshot_json) as RemoteCartSnapshot;
}

export function saveRemoteCartSnapshot(snapshot: RemoteCartSnapshot): void {
  db.prepare(`
    INSERT INTO remote_cart_snapshots (provider, source_type, snapshot_json, verified_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(provider) DO UPDATE SET
      source_type = excluded.source_type,
      snapshot_json = excluded.snapshot_json,
      verified_at = excluded.verified_at
  `).run(snapshot.provider, snapshot.sourceType, JSON.stringify(snapshot), snapshot.verifiedAt);
}

export function clearRemoteCartSnapshot(provider: ProviderId): number {
  const result = db.prepare('DELETE FROM remote_cart_snapshots WHERE provider = ?').run(provider);
  return Number(result.changes ?? 0);
}

// ---- Sync Jobs ----

export function createSyncJob(params: {
  id: string;
  provider: ProviderId;
  status: SyncStatus;
  diff: CartDiffEntry[];
  steps: SyncStepEvent[];
  userApproved: boolean;
}): SyncJob {
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO sync_jobs (
      id, provider, status, diff_json, steps_json, remote_cart_json,
      user_approved, started_at, completed_at, error_message
    ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, NULL, NULL)
  `).run(
    params.id,
    params.provider,
    params.status,
    JSON.stringify(params.diff),
    JSON.stringify(params.steps),
    params.userApproved ? 1 : 0,
    now,
  );
  return getSyncJob(params.id)!;
}

export function updateSyncJob(
  id: string,
  updates: {
    status?: SyncStatus;
    diff?: CartDiffEntry[];
    steps?: SyncStepEvent[];
    remoteCart?: RemoteCartSnapshot | null;
    completedAt?: string | null;
    errorMessage?: string | null;
  },
): SyncJob | null {
  const existing = getSyncJob(id);
  if (!existing) return null;

  db.prepare(`
    UPDATE sync_jobs
    SET status = ?,
        diff_json = ?,
        steps_json = ?,
        remote_cart_json = ?,
        completed_at = ?,
        error_message = ?
    WHERE id = ?
  `).run(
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
  );

  return getSyncJob(id);
}

export function getSyncJob(id: string): SyncJob | null {
  const row = db.prepare('SELECT * FROM sync_jobs WHERE id = ?').get(id) as unknown as SyncJobRow | undefined;
  return row ? mapSyncJob(row) : null;
}

// ---- Audit Logs ----

export function insertAuditLog(entry: {
  provider: ProviderId | 'system';
  action: string;
  policyDecision: 'allowed' | 'prompted' | 'denied' | 'info';
  summary: string;
  details?: Record<string, unknown> | null;
}): AuditLogEntry {
  const id = `aud-${randomUUID().slice(0, 10)}`;
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO audit_logs (id, provider, action, policy_decision, summary, details_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(id, entry.provider, entry.action, entry.policyDecision, entry.summary, entry.details ? JSON.stringify(entry.details) : null, now);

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

export function listAuditLogs(limit = 50): AuditLogEntry[] {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  const rows = db
    .prepare('SELECT * FROM audit_logs ORDER BY created_at DESC, rowid DESC LIMIT ?')
    .all(safeLimit) as unknown as AuditLogRow[];
  return rows.map(mapAuditLog);
}

export function getDatabasePath(): string {
  return DB_PATH;
}

/**
 * Returns a persistent UUID deviceId per provider (stored in SQLite so Zepto MCP
 * cart fallback keys remain stable across restarts).
 */
export function getOrCreateProviderDeviceId(provider: ProviderId): string {
  const row = db
    .prepare('SELECT device_id FROM provider_connections WHERE provider = ?')
    .get(provider) as { device_id: string | null } | undefined;
  if (row?.device_id) {
    return row.device_id;
  }
  const deviceId = randomUUID();
  db.prepare('UPDATE provider_connections SET device_id = ? WHERE provider = ?').run(
    deviceId,
    provider,
  );
  return deviceId;
}

/**
 * Server-side only credential fetch for McpProviderCartAdapter.
 * Never expose return values directly in HTTP responses.
 */
export function getRawEncryptedCredentials(provider: ProviderId): {
  status: 'connected' | 'disconnected' | 'expired';
  encryptedCredentials: string | null;
  expiresAt: string | null;
} | null {
  const row = db
    .prepare(
      'SELECT status, encrypted_credentials, expires_at FROM provider_connections WHERE provider = ?',
    )
    .get(provider) as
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

// ---- OAuth 2.1 PKCE Sessions ----

export interface OAuthSessionRecord {
  state: string;
  provider: ProviderId;
  codeVerifierEncrypted: string;
  redirectUri: string;
  authorizationEndpoint: string | null;
  tokenEndpoint: string | null;
  createdAt: string;
  expiresAt: string;
}

export function pruneExpiredOAuthSessions(): number {
  const now = new Date().toISOString();
  const res = db.prepare('DELETE FROM oauth_sessions WHERE expires_at <= ?').run(now);
  return Number(res.changes ?? 0);
}

export function saveOAuthSession(input: Omit<OAuthSessionRecord, 'createdAt'>): OAuthSessionRecord {
  pruneExpiredOAuthSessions();
  const createdAt = new Date().toISOString();
  db.prepare(`
    INSERT INTO oauth_sessions (
      state, provider, code_verifier_encrypted, redirect_uri,
      authorization_endpoint, token_endpoint, created_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    input.state,
    input.provider,
    input.codeVerifierEncrypted,
    input.redirectUri,
    input.authorizationEndpoint,
    input.tokenEndpoint,
    createdAt,
    input.expiresAt,
  );
  return { ...input, createdAt };
}

/**
 * Atomically retrieves and deletes an OAuth PKCE session by state.
 * Returns null if missing, already consumed, or expired.
 */
export function consumeOAuthSession(state: string): OAuthSessionRecord | null {
  db.exec('BEGIN IMMEDIATE');
  try {
    const row = db
      .prepare('SELECT * FROM oauth_sessions WHERE state = ?')
      .get(state) as
      | {
          state: string;
          provider: ProviderId;
          code_verifier_encrypted: string;
          redirect_uri: string;
          authorization_endpoint: string | null;
          token_endpoint: string | null;
          created_at: string;
          expires_at: string;
        }
      | undefined;

    if (!row) {
      db.exec('COMMIT');
      return null;
    }

    db.prepare('DELETE FROM oauth_sessions WHERE state = ?').run(state);
    db.exec('COMMIT');

    if (Date.parse(row.expires_at) <= Date.now()) {
      return null;
    }

    return {
      state: row.state,
      provider: row.provider,
      codeVerifierEncrypted: row.code_verifier_encrypted,
      redirectUri: row.redirect_uri,
      authorizationEndpoint: row.authorization_endpoint,
      tokenEndpoint: row.token_endpoint,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
    };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

// ---- Privacy Deletion, Readiness & Lifecycle ----

export interface WipeResult {
  draftCartItems: number;
  remoteSnapshots: number;
  syncJobs: number;
  oauthSessions: number;
  auditLogs: number;
  connectionsReset: number;
}

/**
 * Complete user data deletion helper for privacy / app-review compliance.
 * Removes all draft carts, remote snapshots, sync jobs, OAuth sessions, audit logs,
 * and revokes all encrypted provider credentials back to safe defaults.
 */
export function wipeAllUserData(): WipeResult {
  const now = new Date().toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    const draftCartItems = Number(db.prepare('DELETE FROM draft_cart_items').run().changes ?? 0);
    const remoteSnapshots = Number(db.prepare('DELETE FROM remote_cart_snapshots').run().changes ?? 0);
    const syncJobs = Number(db.prepare('DELETE FROM sync_jobs').run().changes ?? 0);
    const oauthSessions = Number(db.prepare('DELETE FROM oauth_sessions').run().changes ?? 0);
    const auditLogs = Number(db.prepare('DELETE FROM audit_logs').run().changes ?? 0);

    const resetStmt = db.prepare(`
      UPDATE provider_connections
      SET status = 'disconnected',
          account_label = ?,
          read_permission = 'allow',
          cart_write_permission = 'ask',
          encrypted_credentials = NULL,
          expires_at = NULL,
          updated_at = ?
      WHERE provider = ?
    `);
    let connectionsReset = 0;
    connectionsReset += Number(resetStmt.run('Deep-link handoff', now, 'blinkit').changes ?? 0);
    connectionsReset += Number(resetStmt.run('Disconnected', now, 'zepto').changes ?? 0);

    db.exec('COMMIT');
    return {
      draftCartItems,
      remoteSnapshots,
      syncJobs,
      oauthSessions,
      auditLogs,
      connectionsReset,
    };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function pingDatabase(): { ok: boolean; path: string; error?: string } {
  try {
    const row = db.prepare('SELECT 1 AS ok').get() as { ok: number } | undefined;
    return { ok: row?.ok === 1, path: DB_PATH };
  } catch (err) {
    return {
      ok: false,
      path: DB_PATH,
      error: err instanceof Error ? err.message : 'Database ping failed',
    };
  }
}

export function closeDatabase(): void {
  try {
    db.close();
  } catch {
    // Ignore close errors during shutdown.
  }
}
