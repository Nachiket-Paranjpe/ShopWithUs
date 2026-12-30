import type { ProviderId } from '@quicksync/shared';
import type { StoreAdapter } from './types.js';
import { instamartStoreAdapter } from './instamartAdapter.js';
import { zeptoStoreAdapter } from './zeptoAdapter.js';

const STORE_REGISTRY = new Map<ProviderId, StoreAdapter>([
  ['zepto', zeptoStoreAdapter],
  ['instamart', instamartStoreAdapter],
]);

export function getStoreAdapter(provider: ProviderId): StoreAdapter | null {
  return STORE_REGISTRY.get(provider) ?? null;
}

export function listStoreAdapters(): StoreAdapter[] {
  return Array.from(STORE_REGISTRY.values());
}
