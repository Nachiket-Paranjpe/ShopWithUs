import { PROVIDER_META } from '@quicksync/shared';
import {
  checkInstamartPaymentStatus,
  clearInstamartCatalogCache,
  closeInstamartSession,
  getInstamartPaymentMethods,
  getInstamartTokenMeta,
  handleInstamartOAuthCallback,
  InstamartCartAdapter,
  placeInstamartOrder,
  revokeInstamartTokenRemote,
  searchLiveInstamartCatalog,
  startInstamartOAuth,
  syncInstamartLocationPreference,
} from '../instamartMcp.js';
import type { StoreAdapter } from './types.js';

export const instamartStoreAdapter: StoreAdapter = {
  provider: 'instamart',
  meta: PROVIDER_META.instamart,

  startOAuth(userId, options) {
    return startInstamartOAuth(userId, options);
  },

  handleOAuthCallback(userId, code, state) {
    return handleInstamartOAuthCallback(userId, code, state);
  },

  revokeRemote(userId) {
    return revokeInstamartTokenRemote(userId);
  },

  getTokenMeta(userId) {
    return getInstamartTokenMeta(userId);
  },

  searchCatalog(userId, params) {
    return searchLiveInstamartCatalog(userId, params);
  },

  clearCatalogCache(userId) {
    clearInstamartCatalogCache(userId);
  },

  syncLocationPreference(userId) {
    return syncInstamartLocationPreference(userId);
  },

  createCartAdapter(userId) {
    return new InstamartCartAdapter(userId);
  },

  getPaymentMethods() {
    return getInstamartPaymentMethods();
  },

  placeOrder(userId, params) {
    return placeInstamartOrder(userId, params);
  },

  checkPaymentStatus(_userId, orderId) {
    return checkInstamartPaymentStatus(orderId);
  },

  closeUserSession() {
    return closeInstamartSession();
  },
};
