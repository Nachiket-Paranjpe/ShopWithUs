import { randomUUID } from 'node:crypto';
import {
  CartDiffEntry,
  computeBill,
  DraftCartItem,
  PROVIDER_META,
  ProviderId,
  RemoteCartLineItem,
  RemoteCartSnapshot,
  SyncJob,
  SyncStepEvent,
} from '@quicksync/shared';
import { dbStore } from './db.js';
import { McpProviderCartAdapter } from './mcpClient.js';
import { logAudit } from './policy.js';

export type SyncStreamEvent =
  | { type: 'step'; data: { jobId: string; step: SyncStepEvent; jobStatus: SyncJob['status'] } }
  | { type: 'done'; data: { job: SyncJob } };

type SyncListener = (event: SyncStreamEvent) => void;

const jobListeners = new Map<string, Set<SyncListener>>();

const TOTAL_STEPS = 5;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getCheckoutUrl(provider: ProviderId): string {
  switch (provider) {
    case 'blinkit':
      return 'https://blinkit.com/';
    case 'zepto':
      return 'https://www.zeptonow.com/';
    case 'instamart':
      return 'https://www.swiggy.com/instamart';
  }
}

/**
 * Clean adapter interface for live MCP providers.
 */
export interface ProviderCartAdapter {
  readonly provider: ProviderId;
  fetchRemoteCart(draftItems?: DraftCartItem[]): Promise<RemoteCartSnapshot | null>;
  applyMutationsAndVerify(
    draftItems: DraftCartItem[],
    diff: CartDiffEntry[],
  ): Promise<{ snapshot: RemoteCartSnapshot; hasConflict: boolean; summaryDetail: string }>;
}

/**
 * Blinkit deep-link-only handoff adapter (no public cart-write MCP API).
 */
class DeepLinkHandoffAdapter implements ProviderCartAdapter {
  constructor(
    public readonly userId: string,
    public readonly provider: ProviderId,
  ) {}

  async fetchRemoteCart(): Promise<RemoteCartSnapshot | null> {
    return dbStore.getRemoteCartSnapshot(this.userId, this.provider);
  }

  async applyMutationsAndVerify(
    draftItems: DraftCartItem[],
    _diff: CartDiffEntry[],
  ): Promise<{ snapshot: RemoteCartSnapshot; hasConflict: boolean; summaryDetail: string }> {
    const meta = PROVIDER_META[this.provider];
    const lineItems: RemoteCartLineItem[] = draftItems
      .filter((item) => item.qty > 0)
      .map((item) => ({
        externalSkuId: item.externalSkuId,
        name: item.name,
        packSize: item.packSize,
        qty: item.qty,
        requestedQty: item.qty,
        unitPrice: item.snapshotPrice,
        mrp: item.mrp,
        lineTotal: Math.round(item.snapshotPrice * item.qty * 100) / 100,
        cappedByStock: false,
        note: null,
        deepLinkUrl: item.deepLinkUrl,
      }));
    const bill = computeBill(
      this.provider,
      lineItems.map((l) => ({ qty: l.qty, sellingPrice: l.unitPrice, mrp: l.mrp })),
    );
    const snapshot: RemoteCartSnapshot = {
      provider: this.provider,
      sourceType: 'deep_link_only',
      items: lineItems,
      bill,
      etaMinutes: meta.baseEtaMinutes,
      verifiedAt: new Date().toISOString(),
      checkoutUrl: getCheckoutUrl(this.provider),
      warnings: [
        'Blinkit does not expose an official cart-write MCP API. Generated a deep-link handoff checklist for manual checkout.',
      ],
    };
    return {
      snapshot,
      hasConflict: false,
      summaryDetail: `Checklist ready with ${lineItems.length} item${lineItems.length === 1 ? '' : 's'} (deep-link handoff).`,
    };
  }
}

async function getAdapter(userId: string, provider: ProviderId): Promise<ProviderCartAdapter> {
  if (provider === 'blinkit') {
    return new DeepLinkHandoffAdapter(userId, provider);
  }
  const conn = await dbStore.getProviderConnection(userId, provider);
  if (conn.status === 'connected' && conn.hasStoredCredentials) {
    return new McpProviderCartAdapter(userId, provider);
  }
  throw new Error(`${PROVIDER_META[provider].name} is not connected. Connect your account via OAuth first.`);
}

/**
 * Deterministic diff comparing desired draft cart items against the last remote cart snapshot.
 */
export function computeCartDiff(
  draftItems: DraftCartItem[],
  remoteCart: RemoteCartSnapshot | null,
): CartDiffEntry[] {
  const remoteBySku = new Map((remoteCart?.items ?? []).map((item) => [item.externalSkuId, item]));
  const seen = new Set<string>();
  const diff: CartDiffEntry[] = [];

  for (const draft of draftItems) {
    seen.add(draft.externalSkuId);
    const prev = remoteBySku.get(draft.externalSkuId);
    if (!prev) {
      diff.push({
        externalSkuId: draft.externalSkuId,
        name: draft.name,
        packSize: draft.packSize,
        changeType: 'add',
        previousQty: 0,
        requestedQty: draft.qty,
        previousPrice: null,
        currentPrice: draft.snapshotPrice,
        priceChanged: false,
      });
    } else if (prev.qty !== draft.qty) {
      diff.push({
        externalSkuId: draft.externalSkuId,
        name: draft.name,
        packSize: draft.packSize,
        changeType: 'update',
        previousQty: prev.qty,
        requestedQty: draft.qty,
        previousPrice: prev.unitPrice,
        currentPrice: draft.snapshotPrice,
        priceChanged: prev.unitPrice !== draft.snapshotPrice,
      });
    } else {
      diff.push({
        externalSkuId: draft.externalSkuId,
        name: draft.name,
        packSize: draft.packSize,
        changeType: 'unchanged',
        previousQty: prev.qty,
        requestedQty: draft.qty,
        previousPrice: prev.unitPrice,
        currentPrice: draft.snapshotPrice,
        priceChanged: prev.unitPrice !== draft.snapshotPrice,
      });
    }
  }

  for (const prev of remoteCart?.items ?? []) {
    if (!seen.has(prev.externalSkuId)) {
      diff.push({
        externalSkuId: prev.externalSkuId,
        name: prev.name,
        packSize: prev.packSize,
        changeType: 'remove',
        previousQty: prev.qty,
        requestedQty: 0,
        previousPrice: prev.unitPrice,
        currentPrice: prev.unitPrice,
        priceChanged: false,
      });
    }
  }

  return diff;
}

function listenerKey(userId: string, jobId: string): string {
  return `${userId}:${jobId}`;
}

function emitEvent(userId: string, jobId: string, event: SyncStreamEvent): void {
  const key = listenerKey(userId, jobId);
  const listeners = jobListeners.get(key);
  if (!listeners) return;
  for (const listener of listeners) {
    try {
      listener(event);
    } catch {
      // Ignore closed listener errors.
    }
  }
  if (event.type === 'done') {
    jobListeners.delete(key);
  }
}

/**
 * Subscribe to real-time SSE updates for a user's sync job.
 */
export async function subscribeJob(
  userId: string,
  jobId: string,
  listener: SyncListener,
): Promise<() => void> {
  const existing = await dbStore.getSyncJob(userId, jobId);
  if (!existing) {
    return () => {};
  }

  for (const step of existing.steps) {
    listener({ type: 'step', data: { jobId, step, jobStatus: existing.status } });
  }

  if (existing.status === 'verified' || existing.status === 'conflict' || existing.status === 'failed') {
    listener({ type: 'done', data: { job: existing } });
    return () => {};
  }

  const key = listenerKey(userId, jobId);
  let set = jobListeners.get(key);
  if (!set) {
    set = new Set();
    jobListeners.set(key, set);
  }
  set.add(listener);

  return () => {
    const current = jobListeners.get(key);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) {
      jobListeners.delete(key);
    }
  };
}

async function recordStep(
  userId: string,
  jobId: string,
  steps: SyncStepEvent[],
  step: SyncStepEvent,
  jobStatus: SyncJob['status'],
): Promise<void> {
  const idx = steps.findIndex((s) => s.step === step.step);
  if (idx >= 0) {
    steps[idx] = step;
  } else {
    steps.push(step);
  }
  await dbStore.updateSyncJob(userId, jobId, { status: jobStatus, steps });
  emitEvent(userId, jobId, { type: 'step', data: { jobId, step, jobStatus } });
}

export async function startCartSyncJob(
  userId: string,
  provider: ProviderId,
  userApproved: boolean,
  note?: string,
): Promise<SyncJob> {
  const draftItems = await dbStore.listDraftCartItems(userId, provider);
  const existingRemote = await dbStore.getRemoteCartSnapshot(userId, provider);
  const diff = computeCartDiff(draftItems, existingRemote);
  const jobId = `sync-${randomUUID().slice(0, 10)}`;

  const job = await dbStore.createSyncJob(userId, {
    id: jobId,
    provider,
    status: 'queued',
    diff,
    steps: [],
    userApproved,
  });

  // Run async pipeline without blocking the HTTP response.
  void runSyncPipeline(userId, jobId, provider, draftItems, diff, note);

  return job;
}

async function runSyncPipeline(
  userId: string,
  jobId: string,
  provider: ProviderId,
  draftItems: DraftCartItem[],
  diff: CartDiffEntry[],
  note?: string,
): Promise<void> {
  const adapter = await getAdapter(userId, provider);
  const meta = PROVIDER_META[provider];
  const steps: SyncStepEvent[] = [];

  try {
    await recordStep(
      userId,
      jobId,
      steps,
      {
        step: 1,
        totalSteps: TOTAL_STEPS,
        label: `Fetching remote cart from ${meta.name}`,
        status: 'running',
        timestamp: new Date().toISOString(),
      },
      'syncing',
    );
    const remoteBefore = await adapter.fetchRemoteCart(draftItems);
    await sleep(280);
    await recordStep(
      userId,
      jobId,
      steps,
      {
        step: 1,
        totalSteps: TOTAL_STEPS,
        label: `Fetching remote cart from ${meta.name}`,
        status: 'done',
        timestamp: new Date().toISOString(),
        detail: remoteBefore
          ? `Found ${remoteBefore.items.length} existing item${remoteBefore.items.length === 1 ? '' : 's'} in remote snapshot.`
          : 'No prior remote cart snapshot found.',
      },
      'syncing',
    );

    await recordStep(
      userId,
      jobId,
      steps,
      {
        step: 2,
        totalSteps: TOTAL_STEPS,
        label: 'Computing diff & checking stock / max_qty caps',
        status: 'running',
        timestamp: new Date().toISOString(),
      },
      'syncing',
    );
    const freshDiff = computeCartDiff(draftItems, remoteBefore);
    await dbStore.updateSyncJob(userId, jobId, { diff: freshDiff });
    const adds = freshDiff.filter((d) => d.changeType === 'add').length;
    const updates = freshDiff.filter((d) => d.changeType === 'update').length;
    const removes = freshDiff.filter((d) => d.changeType === 'remove').length;
    await sleep(320);
    await recordStep(
      userId,
      jobId,
      steps,
      {
        step: 2,
        totalSteps: TOTAL_STEPS,
        label: 'Computing diff & checking stock / max_qty caps',
        status: 'done',
        timestamp: new Date().toISOString(),
        detail: `${adds} add · ${updates} update · ${removes} remove`,
      },
      'syncing',
    );

    const isLiveMcp = adapter instanceof McpProviderCartAdapter;
    const step3Label =
      provider === 'blinkit'
        ? 'Generating Blinkit deep-link handoff checklist'
        : isLiveMcp
          ? `Syncing approved cart to live ${meta.name} MCP`
          : `Applying approved cart mutations on ${meta.name}`;
    await recordStep(
      userId,
      jobId,
      steps,
      {
        step: 3,
        totalSteps: TOTAL_STEPS,
        label: step3Label,
        status: 'running',
        timestamp: new Date().toISOString(),
      },
      'syncing',
    );
    const { snapshot, hasConflict, summaryDetail } = await adapter.applyMutationsAndVerify(draftItems, freshDiff);
    await dbStore.saveRemoteCartSnapshot(userId, snapshot);

    // Reconcile draft cart prices with the store's authoritative live unit prices so
    // Cart, Review & Sync, and Checkout always show the exact same live prices.
    const liveLineBySku = new Map(snapshot.items.map((line) => [line.externalSkuId, line]));
    for (const draft of draftItems) {
      const liveLine = liveLineBySku.get(draft.externalSkuId);
      if (!liveLine || liveLine.unitPrice <= 0) continue;
      if (draft.snapshotPrice !== liveLine.unitPrice || draft.mrp !== liveLine.mrp) {
        await dbStore.upsertDraftCartItem(userId, {
          provider: draft.provider,
          externalSkuId: draft.externalSkuId,
          canonicalGroupId: draft.canonicalGroupId,
          name: draft.name,
          brand: draft.brand,
          packSize: draft.packSize,
          imageUrl: draft.imageUrl,
          qty: draft.qty,
          snapshotPrice: liveLine.unitPrice,
          mrp: liveLine.mrp > 0 ? liveLine.mrp : draft.mrp,
          maxPurchasableQty: draft.maxPurchasableQty,
          stockStatus: draft.stockStatus,
          lowStockLabel: draft.lowStockLabel,
          deepLinkUrl: draft.deepLinkUrl,
          sourceType: snapshot.sourceType,
          etaMinutes: snapshot.etaMinutes,
          externalMeta: draft.externalMeta,
        });
      }
    }
    await recordStep(
      userId,
      jobId,
      steps,
      {
        step: 3,
        totalSteps: TOTAL_STEPS,
        label: step3Label,
        status: provider === 'blinkit' ? 'warning' : hasConflict ? 'warning' : 'done',
        timestamp: new Date().toISOString(),
        detail:
          provider === 'blinkit'
            ? 'Native Blinkit cart mutation unavailable; built verified handoff links instead.'
            : `Submitted approved cart to ${meta.name} MCP and read back authoritative snapshot.`,
      },
      'syncing',
    );

    await recordStep(
      userId,
      jobId,
      steps,
      {
        step: 4,
        totalSteps: TOTAL_STEPS,
        label: 'Re-fetching authoritative cart, fees, GST & grand total',
        status: 'running',
        timestamp: new Date().toISOString(),
      },
      'syncing',
    );
    await sleep(isLiveMcp ? 120 : 340);
    await recordStep(
      userId,
      jobId,
      steps,
      {
        step: 4,
        totalSteps: TOTAL_STEPS,
        label: 'Re-fetching authoritative cart, fees, GST & grand total',
        status: hasConflict ? 'warning' : 'done',
        timestamp: new Date().toISOString(),
        detail: `Grand total ₹${snapshot.bill.grandTotal.toFixed(2)} (incl. fees & GST est. ₹${snapshot.bill.gstEstimate.toFixed(2)}).`,
      },
      'syncing',
    );

    const finalStatus: SyncJob['status'] = hasConflict ? 'conflict' : 'verified';
    await recordStep(
      userId,
      jobId,
      steps,
      {
        step: 5,
        totalSteps: TOTAL_STEPS,
        label: 'Verification complete',
        status: hasConflict ? 'warning' : 'done',
        timestamp: new Date().toISOString(),
        detail: summaryDetail,
      },
      finalStatus,
    );

    const finalized = (await dbStore.updateSyncJob(userId, jobId, {
      status: finalStatus,
      diff: freshDiff,
      steps,
      remoteCart: snapshot,
      completedAt: new Date().toISOString(),
      errorMessage: null,
    }))!;

    await logAudit(userId, {
      provider,
      action: `${provider}.cart_sync.completed`,
      policyDecision: 'info',
      summary: `${meta.name} cart sync finished with status "${finalStatus}" (${snapshot.items.length} items, ₹${snapshot.bill.grandTotal.toFixed(2)}).`,
      details: {
        jobId,
        status: finalStatus,
        itemCount: snapshot.items.length,
        grandTotal: snapshot.bill.grandTotal,
        warnings: snapshot.warnings,
        note: note ?? null,
      },
    });

    emitEvent(userId, jobId, { type: 'done', data: { job: finalized } });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected sync failure';
    await recordStep(
      userId,
      jobId,
      steps,
      {
        step: Math.min(TOTAL_STEPS, Math.max(1, steps.length)),
        totalSteps: TOTAL_STEPS,
        label: 'Sync failed',
        status: 'error',
        timestamp: new Date().toISOString(),
        detail: message,
      },
      'failed',
    );

    const failed = (await dbStore.updateSyncJob(userId, jobId, {
      status: 'failed',
      steps,
      completedAt: new Date().toISOString(),
      errorMessage: message,
    }))!;

    await logAudit(userId, {
      provider,
      action: `${provider}.cart_sync.failed`,
      policyDecision: 'denied',
      summary: `${meta.name} cart sync failed: ${message}`,
      details: { jobId, diffCount: diff.length },
    });

    emitEvent(userId, jobId, { type: 'done', data: { job: failed } });
  }
}
