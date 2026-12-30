import { describe, expect, it, vi } from 'vitest';
import {
  INSTAMART_CATEGORIES,
  PROVIDER_META,
  ZEPTO_CATEGORIES,
  type DraftCartItem,
  type ProviderId,
} from '@quicksync/shared';
import { buildGuestCatalog, findGuestCatalogOffer } from './guestCatalog.js';
import { resolveInstamartImageUrl } from './instamartMcp.js';

process.env.QUICKSYNC_VAULT_KEY =
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

// Mock ./db.js so importing mcpClient.ts never opens or mutates quicksync.sqlite.
vi.mock('./db.js', () => ({
  dbStore: {
    consumeOAuthSession: async () => null,
    getDefaultLocation: async () => null,
    getOrCreateProviderDeviceId: async () => 'device-uuid-test-1234',
    getProviderConnection: async (_userId: string, provider: ProviderId) => ({
      provider,
      meta: PROVIDER_META[provider],
      status: 'disconnected',
      accountLabel: null,
      readPermission: 'allow',
      cartWritePermission: 'ask',
      hasStoredCredentials: false,
      expiresAt: null,
      updatedAt: new Date(0).toISOString(),
    }),
    getRawEncryptedCredentials: async () => null,
    getRemoteCartSnapshot: async () => null,
    insertAuditLog: async () => undefined,
    saveOAuthSession: async () => undefined,
    storeProviderEncryptedCredentials: async () => undefined,
  },
}));

const {
  buildZeptoUpdateCartPayload,
  chunkQueries,
  countGroupsByCategory,
  dedupeProductGroups,
  extractPastOrderProducts,
  extractProductsFromMultiPayload,
  extractSafePaymentUrl,
  inferCategoryFromQuery,
  maskIndianMobile,
  normalizeIndianMobile,
  normalizeZeptoProduct,
  parsePastOrderNamesText,
  parseZeptoPaymentMethodsText,
  parseZeptoViewCartPayload,
} = await import('./mcpClient.js');

describe('Zepto live MCP normalization & cart payload helpers', () => {
  it('converts Zepto paisa prices to rupees and captures real UUID metadata', () => {
    const raw = {
      id: '0cc9a3dc-20fd-4aab-ae28-10a4ae0507eb',
      productVariantId: '0cc9a3dc-20fd-4aab-ae28-10a4ae0507eb',
      storeProductId: '1e8130de-af68-5315-929b-7467995a9827',
      cartProductId: '0cc9a3dc-20fd-4aab-ae28-10a4ae0507eb',
      name: 'Country Delight Low Fat Cow Milk',
      price: 3900,
      mrp: 4500,
      imageUrl: 'https://cdn.zeptonow.com/production/milk.jpg',
      packSize: '450 ml',
      availableQuantity: 3,
      isAd: false,
      variantId: '0cc9a3dc-20fd-4aab-ae28-10a4ae0507eb',
    };

    const offer = normalizeZeptoProduct(raw, '2026-12-28T05:00:00.000Z', 'Dairy');
    expect(offer).not.toBeNull();
    expect(offer!.provider).toBe('zepto');
    expect(offer!.sourceType).toBe('live_mcp');
    expect(offer!.sellingPrice).toBe(39);
    expect(offer!.mrp).toBe(45);
    expect(offer!.discountPct).toBe(13);
    expect(offer!.stockStatus).toBe('low_stock');
    expect(offer!.lowStockLabel).toBe('Only 3 left');
    expect(offer!.availableQty).toBe(3);
    expect(offer!.maxPurchasableQty).toBe(3);
    expect(offer!.brand).toBe('Country Delight');
    expect(offer!.externalSkuId).toBe('0cc9a3dc-20fd-4aab-ae28-10a4ae0507eb');
    expect(offer!.externalMeta).toMatchObject({
      productVariantId: '0cc9a3dc-20fd-4aab-ae28-10a4ae0507eb',
      storeProductId: '1e8130de-af68-5315-929b-7467995a9827',
      pricePaisa: 3900,
      mrpPaisa: 4500,
      availableQuantity: 3,
    });
  });

  it('rejects non-https image URLs and handles out_of_stock cleanly', () => {
    const offer = normalizeZeptoProduct(
      {
        productVariantId: 'pvid-oos',
        storeProductId: 'spid-oos',
        name: 'Test Item',
        price: 5000,
        mrp: 4000,
        imageUrl: 'javascript:alert(1)',
        packSize: '1 kg',
        availableQuantity: 0,
      },
      '2026-12-28T05:00:00.000Z',
      'Staples',
    );
    expect(offer).not.toBeNull();
    expect(offer!.imageUrl).toBe('');
    expect(offer!.mrp).toBe(50);
    expect(offer!.stockStatus).toBe('out_of_stock');
    expect(offer!.lowStockLabel).toBe('Out of stock');
  });

  it('shapes update_cart payload with exact Zepto schema (deviceId, replaceCart, paisa prices)', () => {
    const draftItem: DraftCartItem = {
      id: 'ci-1',
      provider: 'zepto',
      externalSkuId: 'pvid-1',
      canonicalGroupId: 'zepto-pvid-1',
      name: 'Chitale Milk',
      brand: 'Chitale',
      packSize: '500 ml',
      imageUrl: 'https://cdn.zeptonow.com/chitale.png',
      qty: 2,
      snapshotPrice: 34,
      mrp: 34,
      maxPurchasableQty: 30,
      stockStatus: 'in_stock',
      lowStockLabel: null,
      deepLinkUrl: 'https://www.zeptonow.com/',
      sourceType: 'live_mcp',
      etaMinutes: 10,
      updatedAt: '2026-12-28T05:00:00.000Z',
      externalMeta: {
        productVariantId: 'pvid-1',
        storeProductId: 'spid-1',
        cartProductId: 'cpid-1',
        variantId: 'pvid-1',
        pricePaisa: 3400,
        mrpPaisa: 3400,
        isAd: false,
        availableQuantity: 30,
      },
    };

    const payload = buildZeptoUpdateCartPayload({
      deviceId: 'device-uuid-test-1234',
      draftItems: [draftItem],
      replaceCart: true,
    });

    expect(payload).toEqual({
      deviceId: 'device-uuid-test-1234',
      replaceCart: true,
      cartItems: [
        {
          productVariantId: 'pvid-1',
          storeProductId: 'spid-1',
          quantity: 2,
          name: 'Chitale Milk',
          label: 'Chitale Milk',
          price: 3400,
          mrp: 3400,
          imageUrl: 'https://cdn.zeptonow.com/chitale.png',
          packSize: '500 ml',
          availableQuantity: 30,
          isAd: false,
          variantId: 'pvid-1',
          cartProductId: 'cpid-1',
        },
      ],
    });
  });

  it('rejects items missing Zepto UUIDs and rejects empty carts', () => {
    const legacyItem: DraftCartItem = {
      id: 'ci-legacy',
      provider: 'zepto',
      externalSkuId: 'zepto-veg-tomatoes-500g',
      canonicalGroupId: 'veg-tomatoes-500g',
      name: 'Fresh Hybrid Tomatoes',
      brand: 'Farm Fresh',
      packSize: '500 g',
      imageUrl: 'https://cdn.zeptonow.com/tomatoes.jpg',
      qty: 1,
      snapshotPrice: 25,
      mrp: 36,
      maxPurchasableQty: 5,
      stockStatus: 'in_stock',
      lowStockLabel: null,
      deepLinkUrl: 'https://www.zeptonow.com/',
      sourceType: 'live_mcp',
      etaMinutes: 10,
      updatedAt: '2026-12-28T05:00:00.000Z',
    };

    expect(() =>
      buildZeptoUpdateCartPayload({
        deviceId: 'dev-1',
        draftItems: [legacyItem],
      }),
    ).toThrow(/live Zepto product IDs/i);

    expect(() =>
      buildZeptoUpdateCartPayload({
        deviceId: 'dev-1',
        draftItems: [],
      }),
    ).toThrow(/at least 1 item/i);
  });

  it('parses Zepto view_cart response back from paisa to rupees', () => {
    const snapshot = parseZeptoViewCartPayload(
      {
        isEmpty: false,
        totalItems: 2,
        items: [
          {
            productVariantId: 'pvid-1',
            storeProductId: 'spid-1',
            quantity: 2,
            name: 'Chitale Milk',
            price: 3400,
            mrp: 3600,
            packSize: '500 ml',
          },
        ],
      },
      [],
    );

    expect(snapshot).not.toBeNull();
    expect(snapshot!.sourceType).toBe('live_mcp');
    expect(snapshot!.items).toHaveLength(1);
    expect(snapshot!.items[0].unitPrice).toBe(34);
    expect(snapshot!.items[0].mrp).toBe(36);
    expect(snapshot!.items[0].lineTotal).toBe(68);
    expect(snapshot!.bill.itemTotal).toBe(68);
    expect(snapshot!.bill.itemSavings).toBe(4);
  });

  it('parses Zepto get_payment_methods text cleanly', () => {
    const sample = [
      '💳 **Available Payment Methods**',
      '',
      'Order Total: ₹121',
      'Items in Cart: 2',
      '',
      '1. **Cash on Delivery** (COD)',
      '   → Use tool: create_order',
      '',
      '2. **Pay Online (UPI / Cards / Wallets)** (PAYMENT_LINK)',
      '   → Use tool: create_online_payment_order',
      '',
      'Unavailable methods:',
      '- Zepto Cash (Wallet): Insufficient Zepto Cash balance.',
      '',
      'IMPORTANT: Keep exact names.',
    ].join('\n');

    const parsed = parseZeptoPaymentMethodsText(sample);
    expect(parsed.orderTotal).toBe(121);
    expect(parsed.totalItems).toBe(2);
    expect(parsed.methods.map((m) => m.id)).toEqual(['COD', 'PAYMENT_LINK']);
    expect(parsed.unavailableNotes).toEqual(['Zepto Cash (Wallet): Insufficient Zepto Cash balance.']);
  });

  it('extracts only https payment links and ignores unsafe URLs', () => {
    expect(extractSafePaymentUrl('Pay here: https://payments.zepto.co.in/order/abc123')).toBe(
      'https://payments.zepto.co.in/order/abc123',
    );
    expect(extractSafePaymentUrl({ paymentUrl: 'http://insecure.example.com/pay' })).toBeNull();
    expect(extractSafePaymentUrl('javascript:alert(1)')).toBeNull();
  });

  it('normalizes and masks Indian mobile numbers for Zepto OAuth login', () => {
    expect(normalizeIndianMobile('9876543210')).toBe('9876543210');
    expect(normalizeIndianMobile('+91 98765-43210')).toBe('9876543210');
    expect(normalizeIndianMobile('09876543210')).toBe('9876543210');
    expect(normalizeIndianMobile('1234567890')).toBeNull();
    expect(normalizeIndianMobile('98765')).toBeNull();
    expect(maskIndianMobile('9876543210')).toBe('+91 ••••••3210');
  });

  it('classifies all 14 Zepto categories and supports batching, dedupe, and Buy Again parsing', () => {
    expect(inferCategoryFromQuery('Amul Gold Milk')).toBe('Dairy, Bread & Eggs');
    expect(inferCategoryFromQuery('Fresh Coriander')).toBe('Fruits & Vegetables');
    expect(inferCategoryFromQuery('Pampers Diapers')).toBe('Baby Care');
    expect(inferCategoryFromQuery('Frozen Green Peas')).toBe('Frozen & Non-Veg');
    expect(inferCategoryFromQuery('Vim Dishwash Gel')).toBe('Cleaning & Household');
    expect(inferCategoryFromQuery('Head & Shoulders Shampoo')).toBe('Personal Care & Bath');
    expect(inferCategoryFromQuery('Tomato Ketchup')).toBe('Sauces & Spreads');
    expect(inferCategoryFromQuery('Dairy Milk Chocolate')).toBe('Bakery & Sweet Tooth');
    expect(inferCategoryFromQuery('Green Tea')).toBe('Tea, Coffee & Health');
    expect(inferCategoryFromQuery('Sprite 750ml')).toBe('Cold Drinks & Juices');
    expect(inferCategoryFromQuery('Lays Chips')).toBe('Snacks & Munchies');
    expect(inferCategoryFromQuery('Maggi Noodles')).toBe('Breakfast & Instant Food');
    expect(inferCategoryFromQuery('Roasted Almonds')).toBe('Masala & Dry Fruits');
    expect(inferCategoryFromQuery('Aashirvaad Atta')).toBe('Atta, Rice, Oil & Dals');

    expect(chunkQueries([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(
      extractPastOrderProducts({ items: [{ name: 'Milk' }, null, { name: 'Bread' }] }),
    ).toHaveLength(2);
    expect(extractPastOrderProducts(null)).toEqual([]);

    const offer = normalizeZeptoProduct(
      {
        productVariantId: 'sku-dup',
        storeProductId: 'sp-1',
        name: 'Milk',
        price: 3000,
        mrp: 3500,
      },
      '2026-12-28T05:00:00.000Z',
      'Dairy, Bread & Eggs',
    )!;
    const g1 = {
      canonicalGroupId: offer.canonicalGroupId,
      name: offer.name,
      brand: offer.brand,
      category: offer.category,
      packSize: offer.packSize,
      imageUrl: offer.imageUrl,
      offers: [offer],
      bestOffer: offer,
      unitPriceBest: { price: offer.unitPrice, unitLabel: offer.unitLabel },
    };
    const deduped = dedupeProductGroups([g1, g1]);
    expect(deduped).toHaveLength(1);
    expect(countGroupsByCategory(deduped)).toEqual({ 'Dairy, Bread & Eggs': 1 });

    // Live Zepto `search_multiple_products` shape uses `sections`
    const extracted = extractProductsFromMultiPayload(
      {
        sections: [
          { query: 'milk', products: [{ productVariantId: 'p1', storeProductId: 's1', name: 'Milk' }], totalCount: 1 },
          { query: 'chips', products: [], totalCount: 0 },
        ],
        totalSections: 2,
      },
      ['milk', 'chips'],
    );
    expect(extracted).toHaveLength(1);
    expect(extracted[0].query).toBe('milk');

    // Live Zepto `get_past_order_items` plain-text response parser
    const pastText = [
      'Found 3 unique products from past orders:',
      '',
      '1. Garlic (ordered in 2 orders)',
      '2. Amul Salted Butter (ordered in 1 order)',
      '3. Garlic (ordered in 1 order)',
      '',
      '---',
      '[SYSTEM NOTE: ignore]',
    ].join('\n');
    expect(parsePastOrderNamesText(pastText)).toEqual(['Garlic', 'Amul Salted Butter']);
  });
});

describe('store isolation (Zepto vs Instamart)', () => {
  it('uses completely separate category sets for Zepto and Instamart', () => {
    const zeptoSet = new Set<string>(ZEPTO_CATEGORIES);
    const instamartSet = new Set<string>(INSTAMART_CATEGORIES);

    expect(ZEPTO_CATEGORIES.length).toBeGreaterThan(0);
    expect(INSTAMART_CATEGORIES.length).toBeGreaterThan(0);
    for (const cat of INSTAMART_CATEGORIES) {
      expect(zeptoSet.has(cat)).toBe(false);
    }
    for (const cat of ZEPTO_CATEGORIES) {
      expect(instamartSet.has(cat)).toBe(false);
    }
  });

  it('serves disjoint guest products, SKUs, and deep links per store', () => {
    const zeptoCatalog = buildGuestCatalog({ provider: 'zepto', snapshots: [] });
    const instamartCatalog = buildGuestCatalog({ provider: 'instamart', snapshots: [] });

    expect(zeptoCatalog.categories).toEqual([...ZEPTO_CATEGORIES]);
    expect(instamartCatalog.categories).toEqual([...INSTAMART_CATEGORIES]);

    const zeptoCatCatalog = buildGuestCatalog({
      provider: 'zepto',
      snapshots: [],
      category: ZEPTO_CATEGORIES[0],
    });
    const instamartCatCatalog = buildGuestCatalog({
      provider: 'instamart',
      snapshots: [],
      category: INSTAMART_CATEGORIES[0],
    });

    const zeptoSkus = new Set(zeptoCatCatalog.groups.map((g) => g.bestOffer.externalSkuId));
    const instamartSkus = new Set(instamartCatCatalog.groups.map((g) => g.bestOffer.externalSkuId));
    const zeptoNames = new Set(zeptoCatCatalog.groups.map((g) => g.name.toLowerCase()));
    const instamartNames = new Set(instamartCatCatalog.groups.map((g) => g.name.toLowerCase()));

    for (const sku of instamartSkus) {
      expect(zeptoSkus.has(sku)).toBe(false);
    }
    for (const name of instamartNames) {
      expect(zeptoNames.has(name)).toBe(false);
    }

    // Cross-store SKU lookup must not leak products between stores
    expect(findGuestCatalogOffer('zepto', [], 'ref-tomato-500g')?.provider).toBe('zepto');
    expect(findGuestCatalogOffer('instamart', [], 'ref-tomato-500g')).toBeNull();
    expect(findGuestCatalogOffer('instamart', [], 'im-plum-tomato-500g')?.provider).toBe('instamart');
    expect(findGuestCatalogOffer('zepto', [], 'im-plum-tomato-500g')).toBeNull();
  });

  it('validates Instamart image URLs safely (from GroceryApp)', () => {
    expect(resolveInstamartImageUrl({ imageUrl: 'https://cdn.example.com/item.png' })).toBe(
      'https://cdn.example.com/item.png',
    );
    expect(resolveInstamartImageUrl({ imageUrl: 'javascript:alert(1)' })).toBeNull();
    expect(resolveInstamartImageUrl({ imageUrl: 'data:text/html,hi' })).toBeNull();
    expect(
      resolveInstamartImageUrl({ imageId: 'img-123.png' }, 'https://media.example.com/assets'),
    ).toBe('https://media.example.com/assets/img-123.png');
  });
});
