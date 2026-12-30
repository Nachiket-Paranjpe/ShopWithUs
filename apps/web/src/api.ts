import type {
  AuditLogEntry,
  AuthUser,
  ConnectApiKeyInput,
  CreateLocationInput,
  LocationItem,
  ProductGroup,
  ProviderCartGroup,
  ProviderConnection,
  ProviderId,
  RemoteCartSnapshot,
  SetCartItemInput,
  SyncJob,
  SyncStepEvent,
  TriggerSyncInput,
  UpdateLocationInput,
  UpdatePermissionsInput,
  ZeptoCheckoutConfirmInput,
  ZeptoOrderResult,
  ZeptoPaymentMethodsResponse,
  ZeptoPaymentStatusResult,
} from '@quicksync/shared';

export class ApiError extends Error {
  status: number;
  code?: string;
  details?: unknown;

  constructor(message: string, status: number, code?: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(path, {
    ...init,
    credentials: 'include',
    headers,
  });

  const contentType = res.headers.get('content-type') ?? '';
  const isJson = contentType.includes('application/json');
  const payload = isJson ? await res.json().catch(() => null) : await res.text().catch(() => null);

  if (!res.ok) {
    const errObj = payload as { error?: string; message?: string; code?: string } | null;
    const message =
      (typeof errObj === 'object' && errObj && (errObj.error || errObj.message)) ||
      (typeof payload === 'string' && payload.trim()) ||
      `Request failed (${res.status})`;
    throw new ApiError(message, res.status, errObj?.code, payload);
  }

  return payload as T;
}

function unwrapArray<T>(data: unknown, keys: string[]): T[] {
  if (Array.isArray(data)) return data as T[];
  if (data && typeof data === 'object') {
    const rec = data as Record<string, unknown>;
    for (const key of keys) {
      if (Array.isArray(rec[key])) return rec[key] as T[];
    }
  }
  return [];
}

function unwrapObject<T>(data: unknown, keys: string[]): T {
  if (data && typeof data === 'object') {
    const rec = data as Record<string, unknown>;
    for (const key of keys) {
      if (rec[key] && typeof rec[key] === 'object' && !Array.isArray(rec[key])) {
        return rec[key] as T;
      }
    }
  }
  return data as T;
}

export interface CatalogQuery {
  q?: string;
  category?: string;
  provider?: ProviderId | 'all' | '';
  sort?: 'relevance' | 'lowest_price' | 'unit_price' | 'fastest_eta' | 'discount' | string;
  page?: number;
}

export interface CatalogMeta {
  zeptoLive?: boolean;
  priceSource?: 'live' | 'near_real' | 'reference';
  zeptoError?: string | null;
  page?: number;
  hasMore?: boolean;
  categoryCounts?: Record<string, number>;
  partialFailures?: number;
  rateLimited?: boolean;
  zeptoAddressLabel?: string | null;
  zeptoPostalCode?: string | null;
  zeptoSavedPostalCode?: string | null;
  pincodeMismatch?: boolean;
  pincodeMessage?: string | null;
}

export interface GeocodePlace {
  displayName: string;
  shortArea: string;
  pincode: string | null;
  lat: number;
  lng: number;
  source: 'ola_maps' | 'mappls' | 'openstreetmap_nominatim';
}

export interface ZeptoLocationSyncInfo {
  status: string;
  userPincode: string | null;
  zeptoSavedPostalCode: string | null;
  zeptoAddressLabel: string | null;
  pincodeMismatch: boolean;
  message: string;
}

export interface CatalogResponse {
  groups: ProductGroup[];
  categories: string[];
  total: number;
  meta?: CatalogMeta;
}

export interface CartResponse {
  providers: ProviderCartGroup[];
  totalItems: number;
  estimatedTotal: number;
  totalSavings: number;
}

export const api = {
  async getAuthMe(): Promise<{ authenticated: boolean; user: AuthUser | null }> {
    return request<{ authenticated: boolean; user: AuthUser | null }>('/api/auth/me');
  },

  async signup(input: {
    fullName: string;
    email?: string;
    mobile?: string;
    password: string;
    confirmPassword?: string;
  }): Promise<{ authenticated: boolean; user: AuthUser }> {
    return request<{ authenticated: boolean; user: AuthUser }>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  async login(input: {
    email?: string;
    mobile?: string;
    password: string;
  }): Promise<{
    authenticated: boolean;
    requires2fa?: boolean;
    pending2faToken?: string;
    mobile?: string;
    user?: AuthUser;
  }> {
    return request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  async setup2fa(): Promise<{ secret: string; otpauthUri: string; issuer: string }> {
    return request('/api/auth/2fa/setup', { method: 'POST' });
  },

  async enable2fa(code: string): Promise<{ enabled: boolean; recoveryCodes: string[]; user: AuthUser }> {
    return request('/api/auth/2fa/enable', {
      method: 'POST',
      body: JSON.stringify({ code }),
    });
  },

  async verify2fa(
    pending2faToken: string,
    code: string,
  ): Promise<{ authenticated: boolean; usedRecoveryCode?: boolean; user: AuthUser }> {
    return request('/api/auth/2fa/verify', {
      method: 'POST',
      body: JSON.stringify({ pending2faToken, code }),
    });
  },

  async disable2fa(password: string, code: string): Promise<{ enabled: boolean; user: AuthUser }> {
    return request('/api/auth/2fa/disable', {
      method: 'POST',
      body: JSON.stringify({ password, code }),
    });
  },

  async forgotPassword(identifier: string): Promise<{ sent: boolean; expiresInSeconds: number; devCode?: string }> {
    const body = identifier.includes('@') ? { email: identifier } : { mobile: identifier };
    return request('/api/auth/password/forgot', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  async resetPassword(input: {
    email?: string;
    mobile?: string;
    code: string;
    newPassword: string;
    confirmPassword: string;
  }): Promise<{ ok: boolean }> {
    return request('/api/auth/password/reset', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  async sendOtp(input: {
    mobile: string;
    fullName?: string;
    purpose: 'signup' | 'signin';
  }): Promise<{ sent: boolean; expiresInSeconds: number; devCode?: string }> {
    return request<{ sent: boolean; expiresInSeconds: number; devCode?: string }>(
      '/api/auth/otp/send',
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    );
  },

  async verifyOtp(input: {
    mobile: string;
    code: string;
    fullName?: string;
    purpose: 'signup' | 'signin';
  }): Promise<{ authenticated: boolean; user: AuthUser }> {
    return request<{ authenticated: boolean; user: AuthUser }>('/api/auth/otp/verify', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  async sendEmailOtp(email: string): Promise<{ sent: boolean; expiresInSeconds: number; devCode?: string }> {
    return request('/api/auth/email-otp/send', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
  },

  async verifyEmailOtp(
    email: string,
    code: string,
    fullName?: string,
  ): Promise<{ verified: boolean; authenticated: boolean; email: string; user: AuthUser }> {
    return request('/api/auth/email-otp/verify', {
      method: 'POST',
      body: JSON.stringify({ email, code, fullName }),
    });
  },

  async logout(): Promise<{ ok: boolean }> {
    return request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
  },

  async getLocations(provider?: ProviderId): Promise<LocationItem[]> {
    const qs = provider ? `?provider=${encodeURIComponent(provider)}` : '';
    const data = await request<unknown>(`/api/locations${qs}`);
    return unwrapArray<LocationItem>(data, ['locations', 'items', 'data']);
  },

  async createLocation(
    input: CreateLocationInput,
  ): Promise<{ location: LocationItem; zeptoSync?: ZeptoLocationSyncInfo | null }> {
    const data = await request<{ location: LocationItem; zeptoSync?: ZeptoLocationSyncInfo | null }>(
      '/api/locations',
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    );
    return data;
  },

  async updateLocation(
    id: string,
    input: UpdateLocationInput,
  ): Promise<{ location: LocationItem; zeptoSync?: ZeptoLocationSyncInfo | null }> {
    return request<{ location: LocationItem; zeptoSync?: ZeptoLocationSyncInfo | null }>(
      `/api/locations/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(input),
      },
    );
  },

  async setDefaultLocation(
    id: string,
    provider?: ProviderId,
  ): Promise<{ location: LocationItem; zeptoSync?: ZeptoLocationSyncInfo | null }> {
    const qs = provider ? `?provider=${encodeURIComponent(provider)}` : '';
    return request<{ location: LocationItem; zeptoSync?: ZeptoLocationSyncInfo | null }>(
      `/api/locations/${encodeURIComponent(id)}/default${qs}`,
      {
        method: 'PATCH',
      },
    );
  },

  async deleteLocation(id: string): Promise<{ deleted: boolean; zeptoSync?: ZeptoLocationSyncInfo | null }> {
    return request<{ deleted: boolean; zeptoSync?: ZeptoLocationSyncInfo | null }>(
      `/api/locations/${encodeURIComponent(id)}`,
      {
        method: 'DELETE',
      },
    );
  },

  async clearLocations(): Promise<{ cleared: number; zeptoSync?: ZeptoLocationSyncInfo | null }> {
    return request<{ cleared: number; zeptoSync?: ZeptoLocationSyncInfo | null }>(
      '/api/locations',
      {
        method: 'DELETE',
      },
    );
  },

  async getMapConfig(): Promise<{
    provider: 'ola_maps' | 'mappls' | 'openstreetmap_nominatim';
    olaStyleUrl: string | null;
  }> {
    return request('/api/locations/map-config');
  },

  async geocodeLocation(q: string, pincode?: string): Promise<GeocodePlace[]> {
    const params = new URLSearchParams();
    if (q.trim()) params.set('q', q.trim());
    if (pincode?.trim()) params.set('pincode', pincode.trim());
    const data = await request<{ results: GeocodePlace[] }>(
      `/api/locations/geocode?${params.toString()}`,
    );
    return Array.isArray(data.results) ? data.results : [];
  },

  async reverseGeocodeLocation(lat: number, lng: number): Promise<GeocodePlace | null> {
    const params = new URLSearchParams({
      lat: String(lat),
      lng: String(lng),
    });
    const data = await request<{ result: GeocodePlace | null }>(
      `/api/locations/reverse?${params.toString()}`,
    );
    return data.result ?? null;
  },

  async getCatalog(query: CatalogQuery = {}): Promise<CatalogResponse> {
    const params = new URLSearchParams();
    if (query.q?.trim()) params.set('q', query.q.trim());
    if (query.category && query.category !== 'All') params.set('category', query.category);
    if (query.provider && query.provider !== 'all') params.set('provider', query.provider);
    if (query.sort) params.set('sort', query.sort);
    if (typeof query.page === 'number' && query.page >= 0) params.set('page', String(query.page));

    const qs = params.toString();
    const data = await request<unknown>(`/api/catalog${qs ? `?${qs}` : ''}`);
    const groups = unwrapArray<ProductGroup>(data, ['groups', 'products', 'items', 'data']);

    let categories: string[] = [];
    if (data && typeof data === 'object') {
      const rec = data as Record<string, unknown>;
      if (Array.isArray(rec.categories)) {
        categories = rec.categories.filter((c): c is string => typeof c === 'string');
      }
    }
    if (categories.length === 0) {
      categories = Array.from(new Set(groups.map((g) => g.category).filter(Boolean))).sort();
    }

    const meta =
      data &&
      typeof data === 'object' &&
      (data as Record<string, unknown>).meta &&
      typeof (data as Record<string, unknown>).meta === 'object'
        ? ((data as Record<string, unknown>).meta as CatalogMeta)
        : undefined;

    return {
      groups,
      categories,
      total:
        data && typeof data === 'object' && typeof (data as Record<string, unknown>).total === 'number'
          ? ((data as Record<string, unknown>).total as number)
          : groups.length,
      meta,
    };
  },

  async getProductGroup(groupId: string): Promise<ProductGroup> {
    const data = await request<unknown>(`/api/catalog/${encodeURIComponent(groupId)}`);
    return unwrapObject<ProductGroup>(data, ['group', 'product', 'data']);
  },

  async getCart(): Promise<CartResponse> {
    const data = await request<unknown>('/api/cart');
    const providers = unwrapArray<ProviderCartGroup>(data, ['groups', 'providers', 'carts', 'data']);
    const rec = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
    const totalItems =
      typeof rec.totalItems === 'number'
        ? rec.totalItems
        : providers.reduce(
            (sum, group) => sum + group.items.reduce((s, item) => s + item.qty, 0),
            0,
          );
    const estimatedTotal =
      typeof rec.totalDraftValue === 'number'
        ? rec.totalDraftValue
        : providers.reduce((sum, group) => sum + group.bill.grandTotal, 0);
    const totalSavings =
      typeof rec.totalSavings === 'number'
        ? rec.totalSavings
        : providers.reduce((sum, group) => sum + group.bill.itemSavings, 0);

    return {
      providers,
      totalItems,
      estimatedTotal: Math.round(estimatedTotal * 100) / 100,
      totalSavings: Math.round(totalSavings * 100) / 100,
    };
  },

  async setCartItem(input: SetCartItemInput): Promise<{ clamped?: boolean; reason?: string | null }> {
    return request<{ clamped?: boolean; reason?: string | null }>('/api/cart/items', {
      method: 'PUT',
      body: JSON.stringify(input),
    });
  },

  async clearProviderCart(provider: ProviderId): Promise<unknown> {
    return request<unknown>(`/api/cart/${encodeURIComponent(provider)}`, {
      method: 'DELETE',
    });
  },

  async getRemoteCart(provider: ProviderId): Promise<RemoteCartSnapshot | null> {
    const data = await request<unknown>(`/api/cart/remote/${encodeURIComponent(provider)}`);
    if (!data) return null;
    if (typeof data === 'object' && data !== null && 'remoteCart' in data) {
      return (data as { remoteCart: RemoteCartSnapshot | null }).remoteCart ?? null;
    }
    return unwrapObject<RemoteCartSnapshot>(data, ['snapshot', 'cart', 'data']);
  },

  async startCartSync(provider: ProviderId, input: TriggerSyncInput): Promise<SyncJob> {
    const data = await request<unknown>(`/api/cart/sync/${encodeURIComponent(provider)}`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return unwrapObject<SyncJob>(data, ['job', 'syncJob', 'data']);
  },

  async getSyncJob(jobId: string): Promise<SyncJob> {
    const data = await request<unknown>(`/api/cart/sync/${encodeURIComponent(jobId)}`);
    return unwrapObject<SyncJob>(data, ['job', 'syncJob', 'data']);
  },

  async getConnections(): Promise<ProviderConnection[]> {
    const data = await request<unknown>('/api/connections');
    return unwrapArray<ProviderConnection>(data, ['connections', 'items', 'data']);
  },

  async updateConnectionPermissions(
    provider: ProviderId,
    input: UpdatePermissionsInput,
  ): Promise<ProviderConnection> {
    const data = await request<unknown>(
      `/api/connections/${encodeURIComponent(provider)}/permissions`,
      {
        method: 'PATCH',
        body: JSON.stringify(input),
      },
    );
    return unwrapObject<ProviderConnection>(data, ['connection', 'data']);
  },

  async saveProviderApiKey(
    provider: ProviderId,
    input: ConnectApiKeyInput,
  ): Promise<ProviderConnection> {
    const data = await request<unknown>(
      `/api/connections/${encodeURIComponent(provider)}/api-key`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    );
    return unwrapObject<ProviderConnection>(data, ['connection', 'data']);
  },

  async revokeConnection(provider: ProviderId): Promise<unknown> {
    return request<unknown>(`/api/connections/${encodeURIComponent(provider)}`, {
      method: 'DELETE',
    });
  },

  async startOAuth(
    provider: ProviderId,
    options?: string | { mobileNumber?: string; returnTo?: string },
  ): Promise<{
    mode: 'ready' | 'setup_required' | 'discovery_unavailable' | 'unsupported' | 'error';
    provider: ProviderId;
    mcpEndpoint?: string | null;
    redirectUri?: string;
    authorizationUrl?: string | null;
    mobileMasked?: string | null;
    callbackMode?: 'auto' | 'manual';
    callbackNote?: string | null;
    returnTo?: string | null;
    instructions?: string | string[];
    error?: string;
  }> {
    const payload =
      typeof options === 'string'
        ? options
          ? { mobileNumber: options }
          : undefined
        : options;
    return request(`/api/connections/${encodeURIComponent(provider)}/auth/start`, {
      method: 'POST',
      ...(payload && (payload.mobileNumber || payload.returnTo)
        ? { body: JSON.stringify(payload) }
        : {}),
    });
  },

  async completeManualOAuthCallback(
    provider: ProviderId,
    callbackUrl: string,
    mobileNumber?: string,
  ): Promise<{
    ok: boolean;
    connection?: ProviderConnection;
    expiresAt?: string | null;
    error?: string;
  }> {
    return request(`/api/connections/${encodeURIComponent(provider)}/auth/manual-callback`, {
      method: 'POST',
      body: JSON.stringify({
        callbackUrl,
        ...(mobileNumber ? { mobileNumber } : {}),
      }),
    });
  },

  async deleteAllUserData(): Promise<{ ok: boolean; message: string; timestamp: string }> {
    return request('/api/privacy/delete-all', {
      method: 'POST',
      body: JSON.stringify({ confirm: true }),
    });
  },

  async getAuditLogs(params?: { provider?: string; decision?: string }): Promise<AuditLogEntry[]> {
    const qs = new URLSearchParams();
    if (params?.provider && params.provider !== 'all') qs.set('provider', params.provider);
    if (params?.decision && params.decision !== 'all') qs.set('decision', params.decision);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    const data = await request<unknown>(`/api/audit-logs${suffix}`);
    return unwrapArray<AuditLogEntry>(data, ['logs', 'entries', 'items', 'data']);
  },

  async getZeptoPaymentMethods(): Promise<ZeptoPaymentMethodsResponse> {
    return request<ZeptoPaymentMethodsResponse>('/api/zepto/payment-methods');
  },

  async confirmZeptoOrder(input: ZeptoCheckoutConfirmInput): Promise<ZeptoOrderResult> {
    return request<ZeptoOrderResult>('/api/zepto/checkout/confirm', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  async checkZeptoPaymentStatus(orderId: string): Promise<ZeptoPaymentStatusResult> {
    return request<ZeptoPaymentStatusResult>(
      `/api/zepto/orders/${encodeURIComponent(orderId)}/payment-status`,
    );
  },
};

export interface SyncStreamHandlers {
  onStep?: (step: SyncStepEvent) => void;
  onJob?: (job: SyncJob) => void;
  onComplete?: (job: SyncJob) => void;
  onError?: (errorMessage: string) => void;
}

/**
 * Opens an SSE stream for a sync job and always returns a cleanup function
 * that closes the EventSource safely to prevent leaks.
 */
export function streamSyncJob(jobId: string, handlers: SyncStreamHandlers): () => void {
  const url = `/api/cart/sync/${encodeURIComponent(jobId)}/stream`;
  const source = new EventSource(url, { withCredentials: true });
  let closed = false;

  const safeClose = () => {
    if (closed) return;
    closed = true;
    source.close();
  };

  const handleParsed = (raw: string, eventType: string) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }

    if (!parsed || typeof parsed !== 'object') return;
    const rec = parsed as Record<string, unknown>;

    if (eventType === 'step') {
      if (rec.step && typeof rec.step === 'object' && 'label' in (rec.step as Record<string, unknown>)) {
        handlers.onStep?.(rec.step as SyncStepEvent);
      } else if ('step' in rec && 'totalSteps' in rec && 'label' in rec) {
        handlers.onStep?.(parsed as SyncStepEvent);
      }
      return;
    }

    if ('step' in rec && rec.step && typeof rec.step === 'object' && 'label' in (rec.step as Record<string, unknown>)) {
      handlers.onStep?.(rec.step as SyncStepEvent);
      return;
    }

    if ('step' in rec && 'totalSteps' in rec && 'label' in rec) {
      handlers.onStep?.(parsed as SyncStepEvent);
      return;
    }

    if (eventType === 'complete' || eventType === 'done' || eventType === 'finished') {
      const job = (rec.job as SyncJob | undefined) ?? (parsed as SyncJob);
      handlers.onComplete?.(job);
      safeClose();
      return;
    }

    if (eventType === 'error') {
      handlers.onError?.('message' in rec ? String(rec.message) : 'Sync stream error.');
      safeClose();
      return;
    }

    if ('status' in rec && 'provider' in rec && 'steps' in rec) {
      const job = parsed as SyncJob;
      handlers.onJob?.(job);
      if (job.status === 'verified' || job.status === 'conflict' || job.status === 'failed') {
        handlers.onComplete?.(job);
        safeClose();
      }
      return;
    }

    if ('job' in rec && rec.job && typeof rec.job === 'object') {
      const job = rec.job as SyncJob;
      handlers.onJob?.(job);
      if (job.status === 'verified' || job.status === 'conflict' || job.status === 'failed') {
        handlers.onComplete?.(job);
        safeClose();
      }
    }
  };

  source.addEventListener('step', (e) => handleParsed((e as MessageEvent).data, 'step'));
  source.addEventListener('snapshot', (e) => handleParsed((e as MessageEvent).data, 'job'));
  source.addEventListener('status', (e) => handleParsed((e as MessageEvent).data, 'job'));
  source.addEventListener('complete', (e) => handleParsed((e as MessageEvent).data, 'complete'));
  source.addEventListener('done', (e) => handleParsed((e as MessageEvent).data, 'complete'));
  source.addEventListener('sync_error', (e) => handleParsed((e as MessageEvent).data, 'error'));
  source.onmessage = (e) => handleParsed(e.data, 'message');

  let disposed = false;
  source.onerror = () => {
    if (closed) return;
    // Fall back to fetching the authoritative job status once before failing
    safeClose();
    void api
      .getSyncJob(jobId)
      .then((job) => {
        if (disposed) return;
        handlers.onJob?.(job);
        if (job.status === 'verified' || job.status === 'conflict' || job.status === 'failed') {
          handlers.onComplete?.(job);
        } else {
          handlers.onError?.('Live sync stream interrupted. Refresh to check status.');
        }
      })
      .catch(() => {
        if (disposed) return;
        handlers.onError?.('Connection to sync stream lost.');
      });
  };

  return () => {
    disposed = true;
    safeClose();
  };
}
