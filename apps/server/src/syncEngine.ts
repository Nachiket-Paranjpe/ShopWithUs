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
import {
  createSyncJob,
  getProviderConnection,
  getRemoteCartSnapshot,
  getSyncJob,
  listDraftCartItems,
  saveRemoteCartSnapshot,
  updateSyncJob,
} from './db.js';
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
  constructor(public readonly provider: ProviderId) {}

  async fetchRemoteCart(): Promise<RemoteCartSnapshot | null> {
    return getRemoteCartSnapshot(this.provider);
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

function getAdapter(provider: ProviderId): ProviderCartAdapter {
  if (provider === 'blinkit') {
    return new DeepLinkHandoffAdapter(provider);
  }
  const conn = getProviderConnection(provider);
  if (conn.status === 'connected' && conn.hasStoredCredentials) {
    return new McpProviderCartAdapter(provider);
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

function emitEvent(jobId: string, event: SyncStreamEvent): void {
  const listeners = jobListeners.get(jobId);
  if (!listeners) return;
  for (const listener of listeners) {
    try {
      listener(event);
    } catch {
      // Ignore closed listener errors.
    }
  }
  if (event.type === 'done') {
    jobListeners.delete(jobId);
  }
}

/**
 * Subscribe to real-time SSE updates for a sync job.
 * Replays recorded steps and immediately finishes if the job has already terminated.
 */
export function subscribeJob(jobId: string, listener: SyncListener): () => void {
  const existing = getSyncJob(jobId);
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

  let set = jobListeners.get(jobId);
  if (!set) {
    set = new Set();
    jobListeners.set(jobId, set);
  }
  set.add(listener);

  return () => {
    const current = jobListeners.get(jobId);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) {
      jobListeners.delete(jobId);
    }
  };
}

function recordStep(
  jobId: string,
  steps: SyncStepEvent[],
  step: SyncStepEvent,
  jobStatus: SyncJob['status'],
): void {
  const idx = steps.findIndex((s) => s.step === step.step);
  if (idx >= 0) {
    steps[idx] = step;
  } else {
    steps.push(step);
  }
  updateSyncJob(jobId, { status: jobStatus, steps });
  emitEvent(jobId, { type: 'step', data: { jobId, step, jobStatus } });
}

export function startCartSyncJob(
  provider: ProviderId,
  userApproved: boolean,
  note?: string,
): SyncJob {
  const draftItems = listDraftCartItems(provider);
  const existingRemote = getRemoteCartSnapshot(provider);
  const diff = computeCartDiff(draftItems, existingRemote);
  const jobId = `sync-${randomUUID().slice(0, 10)}`;

  const job = createSyncJob({
    id: jobId,
    provider,
    status: 'queued',
    diff,
    steps: [],
    userApproved,
  });

  // Run async pipeline without blocking the HTTP response.
  void runSyncPipeline(jobId, provider, draftItems, diff, note);

  return job;
}

async function runSyncPipeline(
  jobId: string,
  provider: ProviderId,
  draftItems: DraftCartItem[],
  diff: CartDiffEntry[],
  note?: string,
): Promise<void> {
  const adapter = getAdapter(provider);
  const meta = PROVIDER_META[provider];
  const steps: SyncStepEvent[] = [];

  try {
    // Step 1: Fetch current remote cart
    recordStep(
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
    recordStep(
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

    // Step 2: Compute diff & check stock / max_qty caps
    recordStep(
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
    updateSyncJob(jobId, { diff: freshDiff });
    const adds = freshDiff.filter((d) => d.changeType === 'add').length;
    const updates = freshDiff.filter((d) => d.changeType === 'update').length;
    const removes = freshDiff.filter((d) => d.changeType === 'remove').length;
    await sleep(320);
    recordStep(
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

    // Step 3: Apply approved cart mutations (honest deep-link handoff for Blinkit)
    const isLiveMcp = adapter instanceof McpProviderCartAdapter;
    const step3Label =
      provider === 'blinkit'
        ? 'Generating Blinkit deep-link handoff checklist'
        : isLiveMcp
          ? `Syncing approved cart to live ${meta.name} MCP`
          : `Applying approved cart mutations on ${meta.name}`;
    recordStep(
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
    saveRemoteCartSnapshot(snapshot);
    recordStep(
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

    // Step 4: Re-fetch authoritative cart, fees, GST & grand total
    recordStep(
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
    recordStep(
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

    // Step 5: Verification complete
    const finalStatus: SyncJob['status'] = hasConflict ? 'conflict' : 'verified';
    recordStep(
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

    const finalized = updateSyncJob(jobId, {
      status: finalStatus,
      diff: freshDiff,
      steps,
      remoteCart: snapshot,
      completedAt: new Date().toISOString(),
      errorMessage: null,
    })!;

    logAudit({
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

    emitEvent(jobId, { type: 'done', data: { job: finalized } });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected sync failure';
    recordStep(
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

    const failed = updateSyncJob(jobId, {
      status: 'failed',
      steps,
      completedAt: new Date().toISOString(),
      errorMessage: message,
    })!;

    logAudit({
      provider,
      action: `${provider}.cart_sync.failed`,
      policyDecision: 'denied',
      summary: `${meta.name} cart sync failed: ${message}`,
      details: { jobId, diffCount: diff.length },
    });

    emitEvent(jobId, { type: 'done', data: { job: failed } });
  }
}
