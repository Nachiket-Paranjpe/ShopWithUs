import { ProviderId } from '@quicksync/shared';
import { dbStore } from './db.js';

export type PolicyScope = 'read' | 'cart_write' | 'order_place';

export interface PolicyCheckResult {
  allowed: boolean;
  decision: 'allowed' | 'prompted' | 'denied';
  statusCode: 200 | 403;
  reason: string;
  permissionLevel: 'allow' | 'ask' | 'deny';
}

export interface PolicyCheckOptions {
  action?: string;
  userApproved?: boolean;
  details?: Record<string, unknown>;
}

/**
 * Muse-inspired Sentinel Policy Gate.
 * Every read, cart_write, and order_place operation passes through here and is audited per userId.
 */
export async function checkPolicy(
  userId: string,
  provider: ProviderId,
  scope: PolicyScope,
  options: PolicyCheckOptions = {},
): Promise<PolicyCheckResult> {
  const connection = await dbStore.getProviderConnection(userId, provider);
  const permissionLevel = scope === 'read' ? connection.readPermission : connection.cartWritePermission;
  const action = options.action ?? `${provider}.${scope}`;
  const userApproved = Boolean(options.userApproved);

  if (permissionLevel === 'deny') {
    const reason = `Sentinel blocked ${scope} on ${connection.meta.name} (permission is set to "deny").`;
    await dbStore.insertAuditLog(userId, {
      provider,
      action,
      policyDecision: 'denied',
      summary: reason,
      details: { scope, permissionLevel, userApproved, ...(options.details ?? {}) },
    });
    return {
      allowed: false,
      decision: 'denied',
      statusCode: 403,
      reason,
      permissionLevel,
    };
  }

  if (scope === 'order_place' && !userApproved) {
    const reason = `Explicit user approval required before placing a real order on ${connection.meta.name}.`;
    await dbStore.insertAuditLog(userId, {
      provider,
      action,
      policyDecision: 'prompted',
      summary: reason,
      details: { scope, permissionLevel, userApproved: false, ...(options.details ?? {}) },
    });
    return {
      allowed: false,
      decision: 'prompted',
      statusCode: 403,
      reason,
      permissionLevel,
    };
  }

  if (scope === 'cart_write' && !userApproved) {
    const reason = `Explicit user approval required before syncing cart changes to ${connection.meta.name}.`;
    await dbStore.insertAuditLog(userId, {
      provider,
      action,
      policyDecision: 'prompted',
      summary: reason,
      details: { scope, permissionLevel, userApproved: false, ...(options.details ?? {}) },
    });
    return {
      allowed: false,
      decision: 'prompted',
      statusCode: 403,
      reason,
      permissionLevel,
    };
  }

  if (scope === 'read' && permissionLevel === 'ask' && !userApproved) {
    const reason = `Sentinel requires confirmation to read data from ${connection.meta.name} (permission is set to "ask").`;
    await dbStore.insertAuditLog(userId, {
      provider,
      action,
      policyDecision: 'prompted',
      summary: reason,
      details: { scope, permissionLevel, userApproved: false, ...(options.details ?? {}) },
    });
    return {
      allowed: false,
      decision: 'prompted',
      statusCode: 403,
      reason,
      permissionLevel,
    };
  }

  const reason =
    scope === 'order_place'
      ? `Sentinel allowed user-approved real order placement on ${connection.meta.name}.`
      : scope === 'cart_write'
        ? `Sentinel allowed user-approved cart sync to ${connection.meta.name}.`
        : `Sentinel allowed ${scope} on ${connection.meta.name} (permission: ${permissionLevel}).`;

  await dbStore.insertAuditLog(userId, {
    provider,
    action,
    policyDecision: 'allowed',
    summary: reason,
    details: { scope, permissionLevel, userApproved, ...(options.details ?? {}) },
  });

  return {
    allowed: true,
    decision: 'allowed',
    statusCode: 200,
    reason,
    permissionLevel,
  };
}

export async function logAudit(
  userId: string,
  entry: {
    provider: ProviderId | 'system';
    action: string;
    policyDecision?: 'allowed' | 'prompted' | 'denied' | 'info';
    summary: string;
    details?: Record<string, unknown> | null;
  },
): Promise<void> {
  await dbStore.insertAuditLog(userId, {
    provider: entry.provider,
    action: entry.action,
    policyDecision: entry.policyDecision ?? 'info',
    summary: entry.summary,
    details: entry.details ?? null,
  });
}
