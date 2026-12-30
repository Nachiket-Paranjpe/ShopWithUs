import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  ChevronDown,
  MapPin,
  Search,
  ShoppingBag,
  ShoppingCart,
  User,
  UserCheck,
  X,
  Zap,
} from 'lucide-react';
import {
  BUY_AGAIN_CATEGORY,
  getProviderCategories,
  PROVIDER_META,
  type AuthUser,
  type CreateLocationInput,
  type ProductGroup,
  type ProductOffer,
  type ProviderCartGroup,
  type ProviderId,
} from '@quicksync/shared';
import { api, ApiError } from './api';
import { getStoreTheme, STORE_ORDER, type StoreFilter } from './lib/theme';
import { ProductCard } from './components/ProductCard';
import { CategoryGrid } from './components/CategoryGrid';
import { ProductDetailSheet } from './components/ProductDetailSheet';
import { LocationSheet } from './components/LocationSheet';
import { CartSyncView } from './components/CartSyncView';
import { SyncApprovalModal } from './components/SyncApprovalModal';
import { ActivityLogView } from './components/ActivityLogView';
import { LoginView } from './components/LoginView';
import { ShopWithUsAuthView } from './components/ShopWithUsAuthView';
import { AccountSecurityModal } from './components/AccountSecurityModal';
import { useToast } from './components/Toast';

type AppTab = 'shop' | 'cart' | 'log' | 'login';

const STORE_PILLS: Array<{ id: StoreFilter; label: string; dot: string }> = [
  { id: 'zepto', label: 'Zepto', dot: '#F9105E' },
  { id: 'instamart', label: 'Instamart', dot: '#FC8019' },
];

export function App() {
  const queryClient = useQueryClient();
  const { showToast } = useToast();

  const [activeTab, setActiveTab] = useState<AppTab>('shop');
  const [activeStore, setActiveStore] = useState<StoreFilter>('zepto');
  const activeProvider: ProviderId = activeStore === 'instamart' ? 'instamart' : 'zepto';
  const [activeCategory, setActiveCategory] = useState<string>('All');
  const sortBy = 'lowest_price';
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [extraGroups, setExtraGroups] = useState<ProductGroup[]>([]);
  const [loadedPage, setLoadedPage] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMorePages, setHasMorePages] = useState<boolean | null>(null);
  const [knownCategoriesByStore, setKnownCategoriesByStore] = useState<
    Record<ProviderId, string[]>
  >({
    zepto: [...getProviderCategories('zepto')],
    instamart: [...getProviderCategories('instamart')],
    blinkit: [...getProviderCategories('blinkit')],
  });
  const [allCategoryCountsByStore, setAllCategoryCountsByStore] = useState<
    Record<ProviderId, Record<string, number>>
  >({
    zepto: {},
    instamart: {},
    blinkit: {},
  });

  const [detailGroup, setDetailGroup] = useState<ProductGroup | null>(null);
  const [locationSheetOpen, setLocationSheetOpen] = useState(false);
  const [syncModalGroup, setSyncModalGroup] = useState<ProviderCartGroup | null>(null);
  const [returnState, setReturnState] = useState<{
    tab: 'shop' | 'cart' | 'log';
    category: string;
    q: string;
    resumeCheckoutProvider: ProviderId | null;
  }>({ tab: 'shop', category: 'All', q: '', resumeCheckoutProvider: null });
  const [pendingResumeCheckout, setPendingResumeCheckout] = useState<ProviderId | null>(null);
  const [startingStoreSignIn, setStartingStoreSignIn] = useState(false);
  const [showAccountAuth, setShowAccountAuth] = useState(false);
  const [accountAuthScreen, setAccountAuthScreen] = useState<'signup' | 'signin'>('signup');
  const [accountModalOpen, setAccountModalOpen] = useState(false);

  const buildReturnToUrl = (state = returnState): string => {
    const params = new URLSearchParams();
    params.set('tab', state.tab);
    if (state.category && state.category !== 'All') {
      params.set('cat', state.category);
    }
    if (state.q.trim()) {
      params.set('q', state.q.trim());
    }
    if (state.resumeCheckoutProvider) {
      params.set('resumeCheckout', state.resumeCheckoutProvider);
    }
    return `/?${params.toString()}`;
  };

  const openLoginScreen = async (options?: {
    resumeCheckoutProvider?: ProviderId | null;
    forceAccountView?: boolean;
  }) => {
    const targetProvider = options?.resumeCheckoutProvider ?? activeProvider;
    const nextReturn = {
      tab: activeTab === 'login' ? returnState.tab : (activeTab as 'shop' | 'cart' | 'log'),
      category: activeCategory,
      q: searchInput,
      resumeCheckoutProvider: options?.resumeCheckoutProvider ?? null,
    };
    setReturnState(nextReturn);
    try {
      sessionStorage.setItem('swu_return_state', JSON.stringify(nextReturn));
    } catch {
      // Ignore storage errors in private mode.
    }

    const targetConnected =
      targetProvider === 'instamart' ? isInstamartConnected : isZeptoConnected;
    if (options?.forceAccountView || (targetConnected && !options?.resumeCheckoutProvider)) {
      setActiveTab('login');
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    try {
      setStartingStoreSignIn(true);
      const res = await api.startOAuth(targetProvider, {
        returnTo: buildReturnToUrl(nextReturn),
      });
      if (res.mode === 'ready' && res.authorizationUrl) {
        window.location.assign(res.authorizationUrl);
        return;
      }
      showToast(
        res.error || `Could not open ${getStoreTheme(targetProvider).shortLabel} sign-in page.`,
        'error',
      );
      setActiveTab('login');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Unable to start store sign-in.',
        'error',
      );
      setActiveTab('login');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } finally {
      setStartingStoreSignIn(false);
    }
  };

  const completeReturnAfterLogin = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['connections'] }),
      queryClient.invalidateQueries({ queryKey: ['catalog'] }),
      queryClient.invalidateQueries({ queryKey: ['cart'] }),
      queryClient.invalidateQueries({ queryKey: ['audit-logs'] }),
    ]);
    try {
      sessionStorage.removeItem('swu_return_state');
    } catch {
      // Ignore.
    }
    setActiveCategory(returnState.category || 'All');
    setSearchInput(returnState.q || '');
    setDebouncedQuery((returnState.q || '').trim());
    if (returnState.resumeCheckoutProvider) {
      setActiveTab('cart');
      setPendingResumeCheckout(returnState.resumeCheckoutProvider);
    } else {
      setActiveTab(returnState.tab || 'shop');
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const theme = getStoreTheme(activeStore);

  // Sync dynamic CSS variables & theme-color meta tag
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--store-header-bg', theme.headerBg);
    root.style.setProperty('--store-header-text', theme.headerText);
    root.style.setProperty('--store-cta', theme.ctaBg);
    root.style.setProperty('--store-cta-text', theme.ctaText);
    root.style.setProperty('--store-wash', theme.softWash);
    root.style.setProperty('--store-border', theme.borderTint);

    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme.headerBg);
  }, [theme]);

  // Handle OAuth redirect back from provider callback (?tab=shop&cat=...&q=...&connected=zepto&resumeCheckout=zepto)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const tabParam = params.get('tab');
    const catParam = params.get('cat');
    const qParam = params.get('q');
    const resumeCheckout = params.get('resumeCheckout');
    const connected = params.get('connected');
    const oauthError = params.get('oauthError');

    if (catParam) setActiveCategory(catParam);
    if (qParam) {
      setSearchInput(qParam);
      setDebouncedQuery(qParam.trim());
    }
    if (tabParam === 'cart' || tabParam === 'log' || tabParam === 'shop' || tabParam === 'login') {
      setActiveTab(tabParam);
    }
    if (resumeCheckout === 'zepto' || resumeCheckout === 'instamart' || resumeCheckout === 'blinkit') {
      setPendingResumeCheckout(resumeCheckout);
    }
    if (connected) {
      showToast(
        `${connected === 'zepto' ? 'Zepto' : connected === 'instamart' ? 'Swiggy Instamart' : connected} connected! Loading live prices…`,
        'success',
      );
      setExtraGroups([]);
      setLoadedPage(0);
      setHasMorePages(null);
      queryClient.removeQueries({ queryKey: ['catalog'] });
      void queryClient.invalidateQueries({ queryKey: ['connections'] });
      void queryClient.invalidateQueries({ queryKey: ['catalog'] });
      void queryClient.invalidateQueries({ queryKey: ['cart'] });
      void queryClient.invalidateQueries({ queryKey: ['audit-logs'] });
      try {
        sessionStorage.removeItem('swu_return_state');
      } catch {
        // Ignore.
      }
    } else if (oauthError) {
      showToast(oauthError, 'error');
    }
    if (tabParam || catParam || qParam || resumeCheckout || connected || oauthError) {
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, [queryClient, showToast]);

  // Debounce search input
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
    }, 240);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // Queries
  const authQuery = useQuery({
    queryKey: ['auth-me'],
    queryFn: () => api.getAuthMe(),
  });
  const authUser: AuthUser | null = authQuery.data?.user ?? null;

  const locationsQuery = useQuery({
    queryKey: ['locations', activeProvider],
    queryFn: () => api.getLocations(activeProvider),
  });

  const connectionsQuery = useQuery({
    queryKey: ['connections'],
    queryFn: () => api.getConnections(),
  });
  const activeConnectedForQuery =
    (connectionsQuery.data ?? []).find((c) => c.provider === activeProvider)?.status === 'connected';

  const catalogQuery = useQuery({
    queryKey: ['catalog', debouncedQuery, activeCategory, activeStore, sortBy, activeConnectedForQuery],
    queryFn: () =>
      api.getCatalog({
        q: debouncedQuery,
        category: activeCategory,
        provider: activeStore,
        sort: sortBy,
        page: 0,
      }),
    // Never serve stale 5-minute guest cache after the user signs in to a live store.
    staleTime: activeConnectedForQuery ? 30_000 : 5 * 60_000,
    refetchOnWindowFocus: activeConnectedForQuery,
  });

  // Reset paginated extras whenever filters or store connection state change
  useEffect(() => {
    setExtraGroups([]);
    setLoadedPage(0);
    setHasMorePages(null);
  }, [debouncedQuery, activeCategory, activeStore, sortBy, activeConnectedForQuery]);

  // Capture category list & counts whenever page 0 completes
  useEffect(() => {
    const data = catalogQuery.data;
    if (!data) return;
    const storeKey: ProviderId = activeProvider;
    if (data.categories.length > 0) {
      setKnownCategoriesByStore((prev) => ({
        ...prev,
        [storeKey]: Array.from(new Set([...data.categories, ...(prev[storeKey] ?? [])])),
      }));
    }
    if (activeCategory === 'All' && !debouncedQuery && data.meta?.categoryCounts) {
      setAllCategoryCountsByStore((prev) => ({
        ...prev,
        [storeKey]: data.meta?.categoryCounts ?? {},
      }));
    }
    setHasMorePages((prev) => (prev === null ? Boolean(data.meta?.hasMore) : prev));
  }, [catalogQuery.data, activeCategory, debouncedQuery, activeProvider]);

  const cartQuery = useQuery({
    queryKey: ['cart'],
    queryFn: () => api.getCart(),
  });

  const auditLogsQuery = useQuery({
    queryKey: ['audit-logs'],
    queryFn: () => api.getAuditLogs(),
    enabled: activeTab === 'log',
  });

  // Mutations
  const setCartItemMutation = useMutation({
    mutationFn: (vars: {
      provider: ProviderId;
      externalSkuId: string;
      qty: number;
      name: string;
    }) =>
      api.setCartItem({
        provider: vars.provider,
        externalSkuId: vars.externalSkuId,
        qty: vars.qty,
      }),
    onSuccess: (data, vars) => {
      void queryClient.invalidateQueries({ queryKey: ['cart'] });
      void queryClient.invalidateQueries({ queryKey: ['audit-logs'] });
      if (data?.clamped && data.reason) {
        showToast(data.reason, 'warning');
      } else if (vars.qty === 0) {
        showToast(`Removed ${vars.name} from ${getStoreTheme(vars.provider).shortLabel}`, 'info');
      }
    },
    onError: (err) => {
      showToast(err instanceof Error ? err.message : 'Could not update cart item', 'error');
    },
  });

  const clearCartMutation = useMutation({
    mutationFn: (provider: ProviderId) => api.clearProviderCart(provider),
    onSuccess: (_data, provider) => {
      void queryClient.invalidateQueries({ queryKey: ['cart'] });
      void queryClient.invalidateQueries({ queryKey: ['audit-logs'] });
      showToast(`Cleared ${getStoreTheme(provider).shortLabel} draft cart`, 'info');
    },
    onError: (err) => {
      showToast(err instanceof Error ? err.message : 'Could not clear cart', 'error');
    },
  });

  const qtyBySku = useMemo(() => {
    const map: Record<string, number> = {};
    for (const group of cartQuery.data?.providers ?? []) {
      for (const item of group.items) {
        map[`${item.provider}:${item.externalSkuId}`] = item.qty;
      }
    }
    return map;
  }, [cartQuery.data]);

  const storeBaseCategories = useMemo(
    () => getProviderCategories(activeProvider),
    [activeProvider],
  );

  const categories = useMemo(() => {
    const known = knownCategoriesByStore[activeProvider] ?? [];
    const merged = Array.from(
      new Set([...storeBaseCategories, ...known, ...(catalogQuery.data?.categories ?? [])]),
    ).filter(Boolean);
    const hasBuyAgain = merged.includes(BUY_AGAIN_CATEGORY);
    const extras = merged.filter(
      (c) => c !== BUY_AGAIN_CATEGORY && !storeBaseCategories.includes(c),
    );
    return ['All', ...(hasBuyAgain ? [BUY_AGAIN_CATEGORY] : []), ...storeBaseCategories, ...extras];
  }, [storeBaseCategories, knownCategoriesByStore, activeProvider, catalogQuery.data?.categories]);

  const defaultLocation = useMemo(() => {
    const locs = locationsQuery.data ?? [];
    return locs.find((l) => l.isDefault) ?? locs[0] ?? null;
  }, [locationsQuery.data]);

  const storeCartGroups = useMemo(
    () => (cartQuery.data?.providers ?? []).filter((g) => STORE_ORDER.includes(g.provider)),
    [cartQuery.data],
  );
  const totalItems = useMemo(
    () => storeCartGroups.reduce((sum, g) => sum + g.items.reduce((s, i) => s + i.qty, 0), 0),
    [storeCartGroups],
  );
  const estimatedTotal = useMemo(
    () => storeCartGroups.reduce((sum, g) => sum + g.bill.grandTotal, 0),
    [storeCartGroups],
  );
  const activeCartStoresCount = storeCartGroups.filter((g) => g.items.length > 0).length;

  const zeptoConnection = useMemo(
    () => (connectionsQuery.data ?? []).find((c) => c.provider === 'zepto') ?? null,
    [connectionsQuery.data],
  );
  const instamartConnection = useMemo(
    () => (connectionsQuery.data ?? []).find((c) => c.provider === 'instamart') ?? null,
    [connectionsQuery.data],
  );
  const activeConnection = activeProvider === 'instamart' ? instamartConnection : zeptoConnection;
  const isZeptoConnected = zeptoConnection?.status === 'connected';
  const isInstamartConnected = instamartConnection?.status === 'connected';
  const isStoreConnected = activeProvider === 'instamart' ? isInstamartConnected : isZeptoConnected;
  const isStoreExpired = activeConnection?.status === 'expired';

  // If returning from Checkout Login Gate, auto-open SyncApprovalModal once cart & connection are fresh.
  useEffect(() => {
    if (!pendingResumeCheckout) return;
    const isTargetConnected =
      pendingResumeCheckout === 'instamart' ? isInstamartConnected : isZeptoConnected;
    if (!isTargetConnected) return;
    const targetGroup = storeCartGroups.find((g) => g.provider === pendingResumeCheckout);
    if (targetGroup && targetGroup.items.length > 0) {
      setSyncModalGroup(targetGroup);
      setPendingResumeCheckout(null);
    }
  }, [pendingResumeCheckout, isZeptoConnected, isInstamartConnected, storeCartGroups]);

  // If the server returns 401 / *_REAUTH_REQUIRED (refresh token expired/revoked), route to LoginView.
  useEffect(() => {
    const err = catalogQuery.error;
    if (
      err instanceof ApiError &&
      (err.status === 401 ||
        err.code === 'ZEPTO_REAUTH_REQUIRED' ||
        err.code === 'INSTAMART_REAUTH_REQUIRED')
    ) {
      void queryClient.invalidateQueries({ queryKey: ['connections'] });
      if (activeTab !== 'login') {
        showToast(
          `Your ${activeProvider === 'instamart' ? 'Swiggy Instamart' : 'Zepto'} session expired — please sign in again.`,
          'warning',
        );
        void openLoginScreen({ forceAccountView: true });
      }
    }
  }, [catalogQuery.error, queryClient, showToast, activeTab, activeProvider]);

  const visibleAuditLogs = useMemo(
    () =>
      (auditLogsQuery.data ?? []).filter(
        (l) => l.provider === 'system' || STORE_ORDER.includes(l.provider),
      ),
    [auditLogsQuery.data],
  );

  const handleSetOfferQty = (offer: ProductOffer, nextQty: number) => {
    setCartItemMutation.mutate({
      provider: offer.provider,
      externalSkuId: offer.externalSkuId,
      qty: nextQty,
      name: offer.name,
    });
  };

  const handleSetCartQty = (
    provider: ProviderId,
    externalSkuId: string,
    nextQty: number,
    name: string,
  ) => {
    setCartItemMutation.mutate({ provider, externalSkuId, qty: nextQty, name });
  };

  const handleSelectDefaultLocation = async (id: string) => {
    const res = await api.setDefaultLocation(id, activeProvider);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['locations'] }),
      queryClient.invalidateQueries({ queryKey: ['catalog'] }),
    ]);
    showToast(
      res.zeptoSync?.message ?? `${theme.shortLabel} delivery pincode updated`,
      res.zeptoSync?.pincodeMismatch ? 'warning' : 'success',
    );
  };

  const handleCreateLocation = async (input: CreateLocationInput) => {
    const res = await api.createLocation({ ...input, provider: activeProvider });
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['locations'] }),
      queryClient.invalidateQueries({ queryKey: ['catalog'] }),
    ]);
    showToast(
      res.zeptoSync?.message ?? `Saved ${input.label} (${input.pincode}) for ${theme.shortLabel}`,
      res.zeptoSync?.pincodeMismatch ? 'warning' : 'success',
    );
  };

  const handleUpdateLocation = async (id: string, input: CreateLocationInput) => {
    const res = await api.updateLocation(id, { ...input, provider: activeProvider });
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['locations'] }),
      queryClient.invalidateQueries({ queryKey: ['catalog'] }),
    ]);
    showToast(
      res.zeptoSync?.message ?? `Updated ${input.label} (${input.pincode}) for ${theme.shortLabel}`,
      res.zeptoSync?.pincodeMismatch ? 'warning' : 'success',
    );
  };

  const handleDeleteLocation = async (id: string) => {
    await api.deleteLocation(id);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['locations'] }),
      queryClient.invalidateQueries({ queryKey: ['catalog'] }),
    ]);
    showToast('Address removed', 'info');
  };

  const handleClearLocations = async () => {
    await api.clearLocations();
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['locations'] }),
      queryClient.invalidateQueries({ queryKey: ['catalog'] }),
    ]);
    showToast('All saved addresses cleared', 'info');
  };

  const handleSyncFinished = () => {
    void queryClient.invalidateQueries({ queryKey: ['cart'] });
    void queryClient.invalidateQueries({ queryKey: ['audit-logs'] });
    void queryClient.invalidateQueries({ queryKey: ['connections'] });
  };

  const groups = useMemo(() => {
    const base = catalogQuery.data?.groups ?? [];
    if (extraGroups.length === 0) return base;
    const seen = new Set<string>();
    const merged: ProductGroup[] = [];
    for (const g of [...base, ...extraGroups]) {
      if (seen.has(g.canonicalGroupId)) continue;
      seen.add(g.canonicalGroupId);
      merged.push(g);
    }
    return [...merged].sort((a, b) => a.bestOffer.sellingPrice - b.bestOffer.sellingPrice);
  }, [catalogQuery.data?.groups, extraGroups]);

  const allCategoryCounts = allCategoryCountsByStore[activeProvider] ?? {};

  const displayCategoryCounts = useMemo(() => {
    if (activeCategory === 'All' && !debouncedQuery) {
      const counts: Record<string, number> = { ...allCategoryCounts };
      if (extraGroups.length > 0) {
        const liveCounts: Record<string, number> = {};
        for (const g of groups) {
          liveCounts[g.category] = (liveCounts[g.category] ?? 0) + 1;
        }
        return { ...counts, ...liveCounts };
      }
      return counts;
    }
    return allCategoryCounts;
  }, [activeCategory, debouncedQuery, allCategoryCounts, extraGroups.length, groups]);

  const categorizedSections = useMemo(() => {
    if (activeCategory !== 'All' || debouncedQuery) return [];
    const byCat = new Map<string, ProductGroup[]>();
    for (const g of groups) {
      const list = byCat.get(g.category) ?? [];
      list.push(g);
      byCat.set(g.category, list);
    }
    const order = [BUY_AGAIN_CATEGORY, ...storeBaseCategories];
    const sections: Array<{ category: string; items: ProductGroup[] }> = [];
    for (const cat of order) {
      const items = byCat.get(cat);
      if (items && items.length > 0) {
        sections.push({ category: cat, items });
        byCat.delete(cat);
      }
    }
    for (const [cat, items] of byCat.entries()) {
      if (items.length > 0) sections.push({ category: cat, items });
    }
    return sections;
  }, [activeCategory, debouncedQuery, groups, storeBaseCategories]);

  const handleLoadMore = async () => {
    if (loadingMore || !hasMorePages) return;
    const nextPage = loadedPage + 1;
    try {
      setLoadingMore(true);
      const res = await api.getCatalog({
        q: debouncedQuery,
        category: activeCategory,
        provider: activeStore,
        sort: sortBy,
        page: nextPage,
      });
      setExtraGroups((prev) => {
        const seen = new Set(prev.map((g) => g.canonicalGroupId));
        const additions = res.groups.filter((g) => !seen.has(g.canonicalGroupId));
        return [...prev, ...additions];
      });
      setLoadedPage(nextPage);
      setHasMorePages(Boolean(res.meta?.hasMore) && res.groups.length > 0);
      if (res.groups.length === 0) {
        showToast('All available items loaded for this view', 'info');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not load more items', 'error');
    } finally {
      setLoadingMore(false);
    }
  };

  const canLoadMore = Boolean(hasMorePages ?? catalogQuery.data?.meta?.hasMore);

  const handleOpenCart = () => {
    setActiveTab('cart');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const shouldShowAuthGate =
    showAccountAuth || (authQuery.isFetched && !authUser && activeTab !== 'login');

  if (shouldShowAuthGate) {
    return (
      <ShopWithUsAuthView
        initialScreen={accountAuthScreen}
        onAuthenticated={async (user) => {
          setShowAccountAuth(false);
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: ['auth-me'] }),
            queryClient.invalidateQueries({ queryKey: ['locations'] }),
            queryClient.invalidateQueries({ queryKey: ['connections'] }),
            queryClient.invalidateQueries({ queryKey: ['catalog'] }),
            queryClient.invalidateQueries({ queryKey: ['cart'] }),
          ]);
          showToast(`Welcome, ${user.fullName}!`, 'success');
        }}
      />
    );
  }

  return (
    <div className="min-h-screen bg-[#F6F2FA] text-[#1C1026]">
      {/* Sticky Deep Plum → Royal Purple Header (Zepto mobile palette) */}
      <header
        style={{
          background:
            activeStore === 'zepto'
              ? 'linear-gradient(135deg, #2E0052 0%, #4B0C80 58%, #6D1BB5 100%)'
              : theme.headerBg,
          color: theme.headerText,
        }}
        className="theme-transition sticky top-0 z-30 pt-safe shadow-[0_3px_14px_rgba(46,0,82,0.22)]"
      >
        <div className="mx-auto max-w-[1280px] px-3 pb-2.5 pt-2 sm:px-4">
          {/* Top Brand + Location Row */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-black/12 shadow-inner">
                <Zap className="h-5 w-5 fill-current" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="font-display truncate text-[17px] font-extrabold leading-none tracking-tight">
                    ShopWithUs
                  </span>
                </div>

                {/* Location Picker Trigger */}
                <button
                  type="button"
                  onClick={() => setLocationSheetOpen(true)}
                  aria-label="Change delivery location"
                  style={{ color: theme.headerSubText }}
                  className="mt-0.5 flex min-h-[28px] max-w-[240px] items-center gap-1 text-left text-[11.5px] font-semibold transition hover:opacity-100 sm:max-w-sm"
                >
                  <MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">
                    {defaultLocation
                      ? `${defaultLocation.label} · ${defaultLocation.fullAddress ?? defaultLocation.area} (${defaultLocation.pincode})`
                      : 'Select delivery address'}
                  </span>
                  <ChevronDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                </button>
              </div>
            </div>

            {/* Right side: Store delivery ETA pill (desktop) + Connected/Sign In button + Cart button */}
            <div className="flex shrink-0 items-center gap-2">
              <div
                style={{
                  backgroundColor: theme.headerChipBg,
                  color: theme.headerText,
                }}
                className="hidden items-center gap-1 rounded-full px-3 py-1.5 text-xs font-extrabold sm:inline-flex"
              >
                <Zap className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                {PROVIDER_META[activeProvider].baseEtaMinutes} min delivery
              </div>

              {authUser ? (
                <div
                  style={{
                    backgroundColor: theme.headerChipBg,
                    color: theme.headerText,
                  }}
                  className="inline-flex h-[44px] items-center gap-2 rounded-xl px-3 text-xs font-extrabold"
                >
                  <span className="whitespace-nowrap">{authUser.fullName}</span>
                  {authUser.authMode === 'password' && (
                    <>
                      <span aria-hidden="true" className="h-3.5 w-px bg-white/30" />
                      <button
                        type="button"
                        onClick={() => setAccountModalOpen(true)}
                        className="whitespace-nowrap underline-offset-2 transition hover:underline"
                      >
                        {authUser.twoFactorEnabled ? '2FA On' : '2FA'}
                      </button>
                    </>
                  )}
                  <span aria-hidden="true" className="h-3.5 w-px bg-white/30" />
                  <button
                    type="button"
                    onClick={() => {
                      void api.logout().then(async () => {
                        setAccountAuthScreen('signin');
                        setShowAccountAuth(true);
                        await queryClient.invalidateQueries({ queryKey: ['auth-me'] });
                        showToast('Signed out of ShopWithUs', 'info');
                      });
                    }}
                    className="whitespace-nowrap underline-offset-2 transition hover:underline"
                  >
                    Sign out
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setAccountAuthScreen('signup');
                    setShowAccountAuth(true);
                  }}
                  title="ShopWithUs Account"
                  aria-label="ShopWithUs Account"
                  style={{
                    backgroundColor: theme.headerChipBg,
                    color: theme.headerText,
                  }}
                  className="inline-flex h-[44px] items-center justify-center gap-1.5 rounded-xl px-3 text-xs font-extrabold transition hover:brightness-95 active:scale-95"
                >
                  <User className="h-4 w-4 shrink-0 sm:hidden" aria-hidden="true" />
                  <span className="hidden whitespace-nowrap sm:inline">Account</span>
                </button>
              )}

              <button
                type="button"
                onClick={handleOpenCart}
                aria-label={totalItems > 0 ? `Open cart (${totalItems} items)` : 'Open cart'}
                style={{
                  backgroundColor: theme.headerChipBg,
                  color: theme.headerText,
                }}
                className="relative flex h-[44px] w-[44px] items-center justify-center rounded-xl transition hover:brightness-95 active:scale-95"
              >
                <ShoppingCart className="h-5 w-5" aria-hidden="true" />
                {totalItems > 0 && (
                  <span className="tabular-nums absolute -right-1 -top-1 flex h-[20px] min-w-[20px] items-center justify-center rounded-full bg-[#EF1362] px-1 text-[10.5px] font-extrabold text-white shadow-sm ring-2 ring-[#4B0C80]">
                    {totalItems}
                  </span>
                )}
              </button>
            </div>
          </div>

          {/* Search Bar on Shop Tab */}
          {activeTab === 'shop' && (
            <div className="mt-2.5">
              <div className="relative flex items-center">
                <Search
                  className="pointer-events-none absolute left-3.5 h-4.5 w-4.5 text-[#5A626D]"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder='Search "milk", "eggs", "atta", "bread"...'
                  aria-label="Search live groceries"
                  className="min-h-[44px] w-full rounded-xl border border-black/5 bg-white pl-10 pr-11 text-[13.5px] font-medium text-[#181818] placeholder:text-[#6B7280] shadow-sm focus:outline-none focus:ring-2 focus:ring-black/20"
                />
                {searchInput && (
                  <button
                    type="button"
                    onClick={() => setSearchInput('')}
                    aria-label="Clear search"
                    className="absolute right-0 flex h-[44px] w-[44px] items-center justify-center rounded-r-xl text-[#5A626D] hover:text-[#181818]"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </header>

      {/* Main Content Container */}
      <main className="mx-auto max-w-[1280px] pb-[84px]">
        {/* SHOP TAB */}
        {activeTab === 'shop' && (
          <div>
            {/* Store Filter Pills (shown only when multiple stores are active) */}
            {STORE_PILLS.length > 1 && (
              <div className="border-b border-[#EAE3F2] bg-white px-3 pt-2.5 sm:px-4">
                <div className="no-scrollbar flex items-center gap-2 overflow-x-auto pb-2">
                  {STORE_PILLS.map((pill) => {
                    const selected = activeStore === pill.id;
                    const pillTheme = getStoreTheme(pill.id);
                    return (
                      <button
                        key={pill.id}
                        type="button"
                        onClick={() => {
                          if (activeStore !== pill.id) {
                            setActiveStore(pill.id);
                            setActiveCategory('All');
                          }
                        }}
                        aria-pressed={selected}
                        style={
                          selected
                            ? {
                                backgroundColor: pillTheme.headerBg,
                                color: pillTheme.headerText,
                                borderColor: pillTheme.headerBg,
                              }
                            : undefined
                        }
                        className={`inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-full border px-4 text-[12.5px] font-extrabold transition active:scale-95 ${
                          selected
                            ? 'shadow-sm'
                            : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#374151] hover:bg-slate-100'
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className="h-2 w-2 rounded-full"
                          style={{
                            backgroundColor: selected ? 'currentColor' : pill.dot,
                            opacity: selected ? 0.85 : 1,
                          }}
                        />
                        {pill.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Full Wrapping Category Grid — shows ALL categories at once */}
            <CategoryGrid
              categories={categories}
              activeCategory={activeCategory}
              counts={displayCategoryCounts}
              totalAllCount={
                activeCategory === 'All' && !debouncedQuery
                  ? groups.length
                  : Object.values(displayCategoryCounts).reduce((a, b) => a + b, 0)
              }
              onSelect={(cat) => {
                setActiveCategory(cat);
                const el = document.getElementById('shop-products-section');
                if (el && cat !== 'All') {
                  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }
              }}
            />

            {/* Live Status Strip + Sort Pills */}
            <div
              id="shop-products-section"
              className="flex flex-col gap-2 px-3 pt-3 sm:flex-row sm:items-center sm:justify-between sm:px-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-xs font-semibold text-[#5A626D]">
                    {catalogQuery.isLoading
                      ? `Loading live catalog across all ${storeBaseCategories.length} categories…`
                      : activeCategory === 'All' && !debouncedQuery && categorizedSections.length > 0
                        ? `${groups.length} ${groups.length === 1 ? 'product' : 'products'} across ${categorizedSections.length} categories`
                        : `${groups.length} ${groups.length === 1 ? 'product' : 'products'}`}
                  </p>
                  {catalogQuery.data?.meta?.zeptoLive ? (
                    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10.5px] font-bold text-emerald-800">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-600" aria-hidden="true" />
                      Live
                    </span>
                  ) : !isStoreConnected ? (
                    <button
                      type="button"
                      onClick={() => void openLoginScreen()}
                      className="inline-flex items-center gap-1 rounded-full border border-[#D8C5EC] bg-white px-2.5 py-0.5 text-[10.5px] font-bold text-[#4B0C80] transition hover:bg-[#F5EEFF]"
                    >
                      Sign in for live prices &amp; stock
                    </button>
                  ) : null}
                </div>
              </div>
            </div>

            {/* Pincode mismatch warning (user pincode always takes precedence) */}
            {catalogQuery.data?.meta?.pincodeMismatch && catalogQuery.data?.meta?.pincodeMessage && (
              <div
                role="alert"
                className="mx-3 mt-2.5 flex items-start justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs text-amber-950 sm:mx-4"
              >
                <p className="leading-snug">
                  <strong>Pincode mismatch:</strong> {catalogQuery.data.meta.pincodeMessage}
                </p>
                <button
                  type="button"
                  onClick={() => setLocationSheetOpen(true)}
                  className="shrink-0 rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-bold text-amber-900 hover:bg-amber-100"
                >
                  Update
                </button>
              </div>
            )}

            {/* Live catalog error banner */}
            {catalogQuery.data?.meta?.rateLimited && (
              <div
                role="alert"
                className="mx-3 mt-2.5 flex items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs text-amber-950 sm:mx-4"
              >
                <p className="leading-snug">
                  <strong>Zepto rate limit reached:</strong> Too many searches in a short window.
                  Wait a bit and retry.
                </p>
                <button
                  type="button"
                  onClick={() => void catalogQuery.refetch()}
                  className="shrink-0 rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-bold text-amber-900 hover:bg-amber-100"
                >
                  Retry
                </button>
              </div>
            )}

            {catalogQuery.data?.meta?.zeptoError && (
              <div className="mx-3 mt-2.5 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs text-amber-950 sm:mx-4">
                <strong>Live catalog unavailable:</strong>{' '}
                {catalogQuery.data.meta.zeptoError}
              </div>
            )}

            {/* Product Grid */}
            <div className="px-3 pt-3 sm:px-4">
              {catalogQuery.isError ? (
                <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-8 text-center">
                  <p className="font-display text-sm font-extrabold text-rose-900">
                    Could not load catalog from server
                  </p>
                  <p className="mt-1 text-xs text-rose-800">
                    {catalogQuery.error instanceof Error
                      ? catalogQuery.error.message
                      : 'Check that the ShopWithUs API server is running on port 3001.'}
                  </p>
                  <button
                    type="button"
                    onClick={() => void catalogQuery.refetch()}
                    className="mt-4 min-h-[44px] rounded-xl bg-rose-700 px-5 text-xs font-extrabold text-white"
                  >
                    Retry
                  </button>
                </div>
              ) : catalogQuery.isLoading ? (
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:gap-3 lg:grid-cols-4">
                  {Array.from({ length: 8 }).map((_, i) => (
                    <div
                      key={i}
                      className="overflow-hidden rounded-[12px] border border-[#EBEBEB] bg-white p-2.5"
                    >
                      <div className="skeleton-shimmer aspect-square w-full rounded-lg" />
                      <div className="skeleton-shimmer mt-2.5 h-3.5 w-3/4 rounded" />
                      <div className="skeleton-shimmer mt-1.5 h-3 w-1/2 rounded" />
                      <div className="mt-3 flex items-center justify-between">
                        <div className="skeleton-shimmer h-5 w-12 rounded" />
                        <div className="skeleton-shimmer h-10 w-20 rounded-lg" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : groups.length === 0 ? (
                <div className="rounded-xl border border-[#EBEBEB] bg-white px-4 py-12 text-center">
                  <ShoppingBag className="mx-auto h-10 w-10 text-slate-300" aria-hidden="true" />
                  <h2 className="font-display mt-3 text-base font-extrabold text-[#181818]">
                    No groceries found
                  </h2>
                  <p className="mt-1 text-xs text-[#5A626D]">
                    Try another search term or adjust your filters.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setSearchInput('');
                      setActiveCategory('All');
                      setActiveStore('zepto');
                    }}
                    className="mt-4 min-h-[44px] rounded-xl bg-[#0C831F] px-5 text-xs font-extrabold text-white"
                  >
                    Reset Filters
                  </button>
                </div>
              ) : (
                <div className="space-y-6">
                  {activeCategory === 'All' && !debouncedQuery && categorizedSections.length > 1 ? (
                    categorizedSections.map((section) => (
                      <section key={section.category} aria-label={section.category} className="space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <h2 className="font-display text-[15px] font-extrabold text-[#1C1026]">
                            {section.category}
                            <span className="ml-2 text-xs font-semibold text-[#6E6378]">
                              ({section.items.length})
                            </span>
                          </h2>
                          <button
                            type="button"
                            onClick={() => {
                              setActiveCategory(section.category);
                              window.scrollTo({ top: 0, behavior: 'smooth' });
                            }}
                            className="shrink-0 text-xs font-extrabold text-[#F9105E] hover:underline"
                          >
                            See all →
                          </button>
                        </div>
                        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:gap-3 lg:grid-cols-4">
                          {section.items.map((group) => (
                            <ProductCard
                              key={group.canonicalGroupId}
                              group={group}
                              activeStore={activeStore}
                              qtyBySku={qtyBySku}
                              onOpenDetail={setDetailGroup}
                              onSetQty={handleSetOfferQty}
                              isBusy={setCartItemMutation.isPending}
                            />
                          ))}
                        </div>
                      </section>
                    ))
                  ) : (
                    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:gap-3 lg:grid-cols-4">
                      {groups.map((group) => (
                        <ProductCard
                          key={group.canonicalGroupId}
                          group={group}
                          activeStore={activeStore}
                          qtyBySku={qtyBySku}
                          onOpenDetail={setDetailGroup}
                          onSetQty={handleSetOfferQty}
                          isBusy={setCartItemMutation.isPending}
                        />
                      ))}
                    </div>
                  )}

                  {canLoadMore && (
                    <div className="flex justify-center pt-2">
                      <button
                        type="button"
                        disabled={loadingMore}
                        onClick={() => void handleLoadMore()}
                        className="inline-flex min-h-[46px] items-center justify-center rounded-xl border border-[#D8CCE8] bg-white px-6 text-xs font-extrabold text-[#4B0C80] shadow-sm transition hover:bg-[#F5EEFF] disabled:opacity-60"
                      >
                        {loadingMore
                          ? 'Loading more from Zepto…'
                          : `Load More Items (page ${loadedPage + 2})`}
                      </button>
                    </div>
                  )}

                  {Boolean(catalogQuery.data?.meta?.partialFailures) && (
                    <p className="text-center text-[11px] font-medium text-amber-800">
                      Some category requests timed out ({catalogQuery.data?.meta?.partialFailures}).
                      Refresh or tap a category chip to retry.
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* CART SYNC TAB */}
        {activeTab === 'cart' && (
          <CartSyncView
            providers={storeCartGroups}
            onSetCartQty={handleSetCartQty}
            onClearStore={(provider) => clearCartMutation.mutate(provider)}
            onReviewAndSync={(group) => {
              if (group.provider === 'zepto' && !isZeptoConnected) {
                showToast('Sign in with Zepto OTP to sync your cart and checkout.', 'info');
                openLoginScreen({ resumeCheckoutProvider: group.provider });
                return;
              }
              setSyncModalGroup(group);
            }}
            onGoShop={() => setActiveTab('shop')}
            isBusy={setCartItemMutation.isPending || clearCartMutation.isPending}
          />
        )}

        {/* ACTIVITY LOG TAB */}
        {activeTab === 'log' && (
          <ActivityLogView
            logs={visibleAuditLogs}
            isLoading={auditLogsQuery.isLoading}
            onRefresh={() => void auditLogsQuery.refetch()}
          />
        )}

        {/* LOGIN / ACCOUNT VIEW */}
        {activeTab === 'login' && (
          <LoginView
            provider={activeProvider}
            connection={activeConnection}
            isLoading={connectionsQuery.isLoading}
            onBackToShop={() => {
              setActiveTab(returnState.tab || 'shop');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            onStartOAuth={async (mobileNumber) => {
              const storeLabel = activeProvider === 'instamart' ? 'Swiggy Instamart' : 'Zepto';
              const res = await api.startOAuth(activeProvider, {
                ...(mobileNumber ? { mobileNumber } : {}),
                returnTo: buildReturnToUrl(),
              });
              showToast(
                res.mode === 'ready'
                  ? res.callbackMode === 'auto'
                    ? `Opened ${storeLabel} sign-in — you will return automatically`
                    : `Opened ${storeLabel} sign-in — paste redirected URL to finish`
                  : res.error || `Could not start ${storeLabel} sign-in`,
                res.mode === 'ready' ? 'success' : 'warning',
              );
              return res;
            }}
            onCheckConnected={async () => {
              const storeLabel = activeProvider === 'instamart' ? 'Swiggy Instamart' : 'Zepto';
              const refreshed = await connectionsQuery.refetch();
              const conn = (refreshed.data ?? []).find((c) => c.provider === activeProvider);
              if (conn?.status === 'connected') {
                await completeReturnAfterLogin();
                showToast(`Signed in to ${storeLabel}!`, 'success');
              }
            }}
            onCompleteManualOAuth={async (callbackUrl, mobileNumber) => {
              const storeLabel = activeProvider === 'instamart' ? 'Swiggy Instamart' : 'Zepto';
              await api.completeManualOAuthCallback(activeProvider, callbackUrl, mobileNumber);
              await completeReturnAfterLogin();
              showToast(`Signed in to ${storeLabel}!`, 'success');
            }}
            onLogout={async () => {
              const storeLabel = activeProvider === 'instamart' ? 'Swiggy Instamart' : 'Zepto';
              await api.revokeConnection(activeProvider);
              await Promise.all([
                queryClient.invalidateQueries({ queryKey: ['connections'] }),
                queryClient.invalidateQueries({ queryKey: ['catalog'] }),
                queryClient.invalidateQueries({ queryKey: ['cart'] }),
                queryClient.invalidateQueries({ queryKey: ['audit-logs'] }),
              ]);
              showToast(`Signed out of ${storeLabel}`, 'info');
            }}
          />
        )}
      </main>

      {/* 3-Tab Bottom Navigation */}
      <nav
        aria-label="Primary navigation"
        className="fixed inset-x-0 bottom-0 z-40 border-t border-[#E5E7EB] bg-white/98 pb-safe shadow-[0_-2px_12px_rgba(16,24,40,0.05)] backdrop-blur-md"
      >
        <div className="mx-auto grid max-w-[1280px] grid-cols-3">
          {(
            [
              { id: 'shop', label: 'Shop', icon: ShoppingBag, badge: 0 },
              { id: 'cart', label: 'Cart', icon: ShoppingCart, badge: totalItems },
              { id: 'log', label: 'Log', icon: Activity, badge: 0 },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveTab(item.id);
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                aria-current={active ? 'page' : undefined}
                style={active ? { color: theme.ctaTextOnWhite } : undefined}
                className={`relative flex min-h-[64px] flex-col items-center justify-center gap-1 px-1 transition ${
                  active ? 'font-extrabold' : 'font-semibold text-[#5A626D] hover:text-[#181818]'
                }`}
              >
                {active && (
                  <span
                    aria-hidden="true"
                    style={{ backgroundColor: theme.ctaBg }}
                    className="absolute top-0 h-[3px] w-10 rounded-b-full"
                  />
                )}
                <span className="relative">
                  <Icon className={`h-5 w-5 ${active ? 'stroke-[2.4]' : 'stroke-[2]'}`} aria-hidden="true" />
                  {item.badge > 0 && (
                    <span
                      style={{
                        backgroundColor: theme.ctaBg,
                        color: theme.ctaText,
                      }}
                      className="tabular-nums absolute -right-2.5 -top-1.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1 text-[10px] font-extrabold leading-none shadow-sm"
                    >
                      {item.badge > 99 ? '99+' : item.badge}
                    </span>
                  )}
                </span>
                <span className="text-[11px] leading-none">{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Modals & Bottom Sheets */}
      <ProductDetailSheet
        group={detailGroup}
        qtyBySku={qtyBySku}
        onClose={() => setDetailGroup(null)}
        onSetQty={handleSetOfferQty}
        isBusy={setCartItemMutation.isPending}
      />

      <LocationSheet
        isOpen={locationSheetOpen}
        providerName={theme.shortLabel}
        locations={locationsQuery.data ?? []}
        onClose={() => setLocationSheetOpen(false)}
        onSelectDefault={handleSelectDefaultLocation}
        onCreateLocation={handleCreateLocation}
        onUpdateLocation={handleUpdateLocation}
        onDeleteLocation={handleDeleteLocation}
        onClearLocations={handleClearLocations}
      />

      <SyncApprovalModal
        group={syncModalGroup}
        onClose={() => setSyncModalGroup(null)}
        onSyncFinished={handleSyncFinished}
      />

      {authUser && (
        <AccountSecurityModal
          isOpen={accountModalOpen}
          user={authUser}
          onClose={() => setAccountModalOpen(false)}
          onUserUpdated={() => {
            void queryClient.invalidateQueries({ queryKey: ['auth-me'] });
          }}
          onSignOut={async () => {
            await api.logout();
            setAccountModalOpen(false);
            setAccountAuthScreen('signin');
            setShowAccountAuth(true);
            await queryClient.invalidateQueries({ queryKey: ['auth-me'] });
            showToast('Signed out of ShopWithUs', 'info');
          }}
        />
      )}
    </div>
  );
}
