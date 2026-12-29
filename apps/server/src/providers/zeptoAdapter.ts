import { PROVIDER_META } from '@quicksync/shared';
import {
  checkZeptoPaymentStatus,
  clearLiveCatalogCache,
  closeMcpSession,
  createOAuthStartSession,
  getConnectionTokenMeta,
  getZeptoPaymentMethods,
  handleOAuthCallback,
  McpProviderCartAdapter,
  placeZeptoOrder,
  revokeProviderTokenRemote,
  searchLiveZeptoCatalog,
  syncZeptoLocationPreference,
} from '../mcpClient.js';
import type { StoreAdapter } from './types.js';

export const zeptoStoreAdapter: StoreAdapter = {
  provider: 'zepto',
  meta: PROVIDER_META.zepto,

  startOAuth(userId, options) {
    return createOAuthStartSession(userId, 'zepto', options);
  },

  handleOAuthCallback(userId, code, state, options) {
    return handleOAuthCallback(userId, 'zepto', code, state, options);
  },

  revokeRemote(userId) {
    return revokeProviderTokenRemote(userId, 'zepto');
  },

  getTokenMeta(userId) {
    return getConnectionTokenMeta(userId, 'zepto');
  },

  searchCatalog(userId, params) {
    return searchLiveZeptoCatalog(userId, params);
  },

  clearCatalogCache(userId) {
    clearLiveCatalogCache(userId, 'zepto');
  },

  syncLocationPreference(userId) {
    return syncZeptoLocationPreference(userId);
  },

  createCartAdapter(userId) {
    return new McpProviderCartAdapter(userId, 'zepto');
  },

  getPaymentMethods(userId) {
    return getZeptoPaymentMethods(userId);
  },

  placeOrder(userId, params) {
    return placeZeptoOrder(userId, params);
  },

  checkPaymentStatus(userId, orderId) {
    return checkZeptoPaymentStatus(userId, orderId);
  },

  closeUserSession(userId) {
    return closeMcpSession(userId, 'zepto');
  },
};
