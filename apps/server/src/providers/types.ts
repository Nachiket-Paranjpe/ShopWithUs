import type {
  ProviderId,
  ProviderMeta,
  ZeptoOrderResult,
  ZeptoPaymentMethodId,
  ZeptoPaymentMethodsResponse,
  ZeptoPaymentStatusResult,
} from '@quicksync/shared';
import type {
  LiveCatalogResult,
  OAuthCallbackResult,
  OAuthStartResult,
  ZeptoLocationSyncResult,
} from '../mcpClient.js';
import type { ProviderCartAdapter } from '../syncEngine.js';

/**
 * Pluggable online retail store adapter contract.
 * Adding a new store (e.g., Blinkit) requires implementing this interface and registering it
 * in `providers/registry.ts` — with zero changes to auth, DB, cart, or location core logic.
 */
export interface StoreAdapter {
  readonly provider: ProviderId;
  readonly meta: ProviderMeta;

  startOAuth(
    userId: string,
    options?: { mobileNumber?: string; returnTo?: string | null },
  ): Promise<OAuthStartResult>;

  handleOAuthCallback(
    userId: string,
    code: string,
    state: string,
    options?: { mobileNumber?: string },
  ): Promise<OAuthCallbackResult>;

  revokeRemote(userId: string): Promise<{ attempted: boolean; revoked: boolean; detail: string }>;

  getTokenMeta(userId: string): Promise<{ hasRefreshToken: boolean }>;

  searchCatalog(
    userId: string,
    params: { q?: string; category?: string; page?: number },
  ): Promise<LiveCatalogResult>;

  clearCatalogCache(userId: string): void;

  syncLocationPreference(userId: string): Promise<ZeptoLocationSyncResult>;

  createCartAdapter(userId: string): ProviderCartAdapter;

  getPaymentMethods(userId: string): Promise<ZeptoPaymentMethodsResponse>;

  placeOrder(
    userId: string,
    params: { paymentMethod: ZeptoPaymentMethodId; userAddressId?: string },
  ): Promise<ZeptoOrderResult>;

  checkPaymentStatus(userId: string, orderId: string): Promise<ZeptoPaymentStatusResult>;

  closeUserSession(userId: string): Promise<void>;
}
