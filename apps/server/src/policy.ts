import { ProviderId } from '@quicksync/shared';
import { getProviderConnection, insertAuditLog } from './db.js';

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
 * Every read and cart_write operation passes through here and is audited to SQLite.
 *
 * Security invariants:
 * 1. `cart_write` mutations ALWAYS require explicit `userApproved === true` on execution.
 * 2. If a provider's permission is set to `deny`, the action is blocked with 403 even if approved.
 * 3. Every decision (`allowed`, `prompted`, `denied`) is durably logged in `audit_logs`.
 */
export function checkPolicy(
  provider: ProviderId,
  scope: PolicyScope,
  options: PolicyCheckOptions = {},
): PolicyCheckResult {
  const connection = getProviderConnection(provider);
  const permissionLevel = scope === 'read' ? connection.readPermission : connection.cartWritePermission;
  const action = options.action ?? `${provider}.${scope}`;
  const userApproved = Boolean(options.userApproved);

  // Hard deny check for both scopes.
  if (permissionLevel === 'deny') {
    const reason = `Sentinel blocked ${scope} on ${connection.meta.name} (permission is set to "deny").`;
    insertAuditLog({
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

  // Order placements ALWAYS enforce explicit human-in-the-loop approval.
  if (scope === 'order_place' && !userApproved) {
    const reason = `Explicit user approval required before placing a real order on ${connection.meta.name}.`;
    insertAuditLog({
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

  // Cart writes ALWAYS enforce explicit human-in-the-loop approval.
  if (scope === 'cart_write' && !userApproved) {
    const reason = `Explicit user approval required before syncing cart changes to ${connection.meta.name}.`;
    insertAuditLog({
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

  // Read scope with "ask" also requires explicit approval flag.
  if (scope === 'read' && permissionLevel === 'ask' && !userApproved) {
    const reason = `Sentinel requires confirmation to read data from ${connection.meta.name} (permission is set to "ask").`;
    insertAuditLog({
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

  insertAuditLog({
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

export function logAudit(entry: {
  provider: ProviderId | 'system';
  action: string;
  policyDecision?: 'allowed' | 'prompted' | 'denied' | 'info';
  summary: string;
  details?: Record<string, unknown> | null;
}): void {
  insertAuditLog({
    provider: entry.provider,
    action: entry.action,
    policyDecision: entry.policyDecision ?? 'info',
    summary: entry.summary,
    details: entry.details ?? null,
  });
}
