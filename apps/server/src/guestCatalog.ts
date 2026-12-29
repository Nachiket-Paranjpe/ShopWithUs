import {
  CATALOG_CATEGORIES,
  computeDiscountPct,
  computeUnitPrice,
  ProductGroup,
  ProductOffer,
  ProviderId,
} from '@quicksync/shared';
import type { PublicPriceSnapshot } from './dbStore.js';

interface ReferenceSeed {
  sku: string;
  name: string;
  brand: string;
  category: (typeof CATALOG_CATEGORIES)[number];
  packSize: string;
  price: number;
  mrp: number;
  imageUrl: string;
}

const REFERENCE_SEEDS: ReferenceSeed[] = [
  {
    sku: 'ref-tomato-500g',
    name: 'Fresh Hybrid Tomato',
    brand: 'Farm Fresh',
    category: 'Fruits & Vegetables',
    packSize: '500 g',
    price: 28,
    mrp: 35,
    imageUrl: 'https://images.unsplash.com/photo-1546470427-e26264be0b11?auto=format&fit=crop&w=400&q=80',
  },
  {
    sku: 'ref-onion-1kg',
    name: 'Red Onion',
    brand: 'Farm Fresh',
    category: 'Fruits & Vegetables',
    packSize: '1 kg',
    price: 44,
    mrp: 55,
    imageUrl: 'https://images.unsplash.com/photo-1518977956812-cd3dbadaaf31?auto=format&fit=crop&w=400&q=80',
  },
  {
    sku: 'ref-amul-taaza-1l',
    name: 'Amul Taaza Toned Milk',
    brand: 'Amul',
    category: 'Dairy, Bread & Eggs',
    packSize: '1 L',
    price: 54,
    mrp: 56,
    imageUrl: 'https://images.unsplash.com/photo-1563636619-e9143da7973b?auto=format&fit=crop&w=400&q=80',
  },
  {
    sku: 'ref-amul-butter-100g',
    name: 'Amul Pasteurised Butter',
    brand: 'Amul',
    category: 'Dairy, Bread & Eggs',
    packSize: '100 g',
    price: 58,
    mrp: 60,
    imageUrl: 'https://images.unsplash.com/photo-1589985270826-4b7bb135bc9d?auto=format&fit=crop&w=400&q=80',
  },
  {
    sku: 'ref-atta-5kg',
    name: 'Aashirvaad Shudh Chakki Atta',
    brand: 'Aashirvaad',
    category: 'Atta, Rice, Oil & Dals',
    packSize: '5 kg',
    price: 245,
    mrp: 280,
    imageUrl: 'https://images.unsplash.com/photo-1586201375761-83865001e31c?auto=format&fit=crop&w=400&q=80',
  },
  {
    sku: 'ref-oil-1l',
    name: 'Fortune Sunlite Refined Sunflower Oil',
    brand: 'Fortune',
    category: 'Atta, Rice, Oil & Dals',
    packSize: '1 L',
    price: 138,
    mrp: 165,
    imageUrl: 'https://images.unsplash.com/photo-1474979266404-7eaacbcd87c5?auto=format&fit=crop&w=400&q=80',
  },
  {
    sku: 'ref-almonds-200g',
    name: 'California Almonds',
    brand: 'Farmley',
    category: 'Masala & Dry Fruits',
    packSize: '200 g',
    price: 215,
    mrp: 279,
    imageUrl: 'https://images.unsplash.com/photo-1508061253366-f7da158b6d46?auto=format&fit=crop&w=400&q=80',
  },
  {
    sku: 'ref-maggi-280g',
    name: 'Maggi 2-Minute Masala Noodles',
    brand: 'Nestle',
    category: 'Breakfast & Instant Food',
    packSize: '280 g',
    price: 56,
    mrp: 60,
    imageUrl: 'https://images.unsplash.com/photo-1612929633738-8fe44f7ec841?auto=format&fit=crop&w=400&q=80',
  },
  {
    sku: 'ref-lays-50g',
    name: 'Lay\'s India\'s Magic Masala',
    brand: 'Lay\'s',
    category: 'Snacks & Munchies',
    packSize: '50 g',
    price: 20,
    mrp: 20,
    imageUrl: 'https://images.unsplash.com/photo-1566478989037-eec170784d0b?auto=format&fit=crop&w=400&q=80',
  },
  {
    sku: 'ref-coke-750ml',
    name: 'Coca-Cola Soft Drink',
    brand: 'Coca-Cola',
    category: 'Cold Drinks & Juices',
    packSize: '750 ml',
    price: 40,
    mrp: 45,
    imageUrl: 'https://images.unsplash.com/photo-1554866585-cd94860890b7?auto=format&fit=crop&w=400&q=80',
  },
  {
    sku: 'ref-tata-tea-500g',
    name: 'Tata Tea Gold',
    brand: 'Tata Tea',
    category: 'Tea, Coffee & Health',
    packSize: '500 g',
    price: 265,
    mrp: 300,
    imageUrl: 'https://images.unsplash.com/photo-1597318181409-cf64d0b5d8a2?auto=format&fit=crop&w=400&q=80',
  },
  {
    sku: 'ref-dairy-milk-130g',
    name: 'Cadbury Dairy Milk Silk',
    brand: 'Cadbury',
    category: 'Bakery & Sweet Tooth',
    packSize: '150 g',
    price: 175,
    mrp: 190,
    imageUrl: 'https://images.unsplash.com/photo-1511381939415-e44015466834?auto=format&fit=crop&w=400&q=80',
  },
  {
    sku: 'ref-ketchup-950g',
    name: 'Kissan Fresh Tomato Ketchup',
    brand: 'Kissan',
    category: 'Sauces & Spreads',
    packSize: '950 g',
    price: 129,
    mrp: 155,
    imageUrl: 'https://images.unsplash.com/photo-1607532941433-304659e8198a?auto=format&fit=crop&w=400&q=80',
  },
  {
    sku: 'ref-surf-1kg',
    name: 'Surf Excel Easy Wash Detergent',
    brand: 'Surf Excel',
    category: 'Cleaning & Household',
    packSize: '1 kg',
    price: 124,
    mrp: 145,
    imageUrl: 'https://images.unsplash.com/photo-1583947215259-38e31be8751f?auto=format&fit=crop&w=400&q=80',
  },
  {
    sku: 'ref-dove-340ml',
    name: 'Dove Intense Repair Shampoo',
    brand: 'Dove',
    category: 'Personal Care & Bath',
    packSize: '340 ml',
    price: 265,
    mrp: 325,
    imageUrl: 'https://images.unsplash.com/photo-1556228720-195a672e8a03?auto=format&fit=crop&w=400&q=80',
  },
  {
    sku: 'ref-pampers-20',
    name: 'Pampers Active Baby Diapers (M)',
    brand: 'Pampers',
    category: 'Baby Care',
    packSize: '20 pcs',
    price: 299,
    mrp: 349,
    imageUrl: 'https://images.unsplash.com/photo-1515488042361-ee00e0ddd4e4?auto=format&fit=crop&w=400&q=80',
  },
  {
    sku: 'ref-peas-500g',
    name: 'Safal Frozen Green Peas',
    brand: 'Safal',
    category: 'Frozen & Non-Veg',
    packSize: '500 g',
    price: 110,
    mrp: 130,
    imageUrl: 'https://images.unsplash.com/photo-1592394533824-9440e5d68530?auto=format&fit=crop&w=400&q=80',
  },
];

function buildOffer(
  provider: ProviderId,
  item: {
    sku: string;
    name: string;
    brand: string;
    category: string;
    packSize: string;
    price: number;
    mrp: number;
    imageUrl: string;
  },
  priceSource: 'near_real' | 'reference',
  priceUpdatedAt: string | null,
): ProductOffer {
  const unit = computeUnitPrice(item.price, item.packSize);
  const now = new Date().toISOString();
  return {
    id: `${provider}-${item.sku}`,
    provider,
    externalSkuId: item.sku,
    canonicalGroupId: `${provider}-${item.sku}`,
    name: item.name,
    brand: item.brand,
    category: item.category,
    packSize: item.packSize,
    unitLabel: unit.unitLabel,
    unitPrice: unit.unitPrice,
    mrp: item.mrp,
    sellingPrice: item.price,
    discountPct: computeDiscountPct(item.mrp, item.price),
    stockStatus: 'in_stock',
    availableQty: null,
    maxPurchasableQty: 10,
    lowStockLabel: null,
    etaMinutes: 10,
    imageUrl: item.imageUrl,
    deepLinkUrl: 'https://www.zeptonow.com/',
    sourceType: 'live_mcp',
    priceSource,
    priceUpdatedAt,
    fetchedAt: now,
    externalMeta: null,
  };
}

export function buildGuestCatalog(params: {
  provider: ProviderId;
  snapshots: PublicPriceSnapshot[];
  q?: string;
  category?: string;
}): {
  groups: ProductGroup[];
  categories: string[];
  categoryCounts: Record<string, number>;
  priceSource: 'near_real' | 'reference';
} {
  const qLower = params.q?.trim().toLowerCase() ?? '';
  const catLower = params.category?.trim().toLowerCase() ?? '';
  const useSnapshots = params.snapshots.length > 0;
  const priceSource: 'near_real' | 'reference' = useSnapshots ? 'near_real' : 'reference';

  const allOffers: ProductOffer[] = useSnapshots
    ? params.snapshots.map((s) =>
        buildOffer(
          params.provider,
          {
            sku: s.externalSkuId,
            name: s.name,
            brand: s.brand,
            category: s.category,
            packSize: s.packSize,
            price: s.price,
            mrp: s.mrp,
            imageUrl: s.imageUrl,
          },
          'near_real',
          s.updatedAt,
        ),
      )
    : REFERENCE_SEEDS.map((s) => buildOffer(params.provider, s, 'reference', null));

  const categoryCounts: Record<string, number> = {};
  for (const offer of allOffers) {
    categoryCounts[offer.category] = (categoryCounts[offer.category] ?? 0) + 1;
  }

  const filtered = allOffers.filter((offer) => {
    if (catLower && catLower !== 'all' && offer.category.toLowerCase() !== catLower) {
      return false;
    }
    if (qLower) {
      const hay = `${offer.name} ${offer.brand} ${offer.category}`.toLowerCase();
      return hay.includes(qLower);
    }
    return true;
  });

  const groups: ProductGroup[] = filtered.map((offer) => ({
    canonicalGroupId: offer.canonicalGroupId,
    name: offer.name,
    brand: offer.brand,
    category: offer.category,
    packSize: offer.packSize,
    imageUrl: offer.imageUrl,
    offers: [offer],
    bestOffer: offer,
    unitPriceBest: { price: offer.unitPrice, unitLabel: offer.unitLabel },
  }));

  return {
    groups,
    categories: [...CATALOG_CATEGORIES],
    categoryCounts,
    priceSource,
  };
}

export function findGuestCatalogOffer(
  provider: ProviderId,
  snapshots: PublicPriceSnapshot[],
  externalSkuId: string,
): ProductOffer | null {
  const snap = snapshots.find((s) => s.externalSkuId === externalSkuId);
  if (snap) {
    return buildOffer(
      provider,
      {
        sku: snap.externalSkuId,
        name: snap.name,
        brand: snap.brand,
        category: snap.category,
        packSize: snap.packSize,
        price: snap.price,
        mrp: snap.mrp,
        imageUrl: snap.imageUrl,
      },
      'near_real',
      snap.updatedAt,
    );
  }
  const seed = REFERENCE_SEEDS.find((s) => s.sku === externalSkuId);
  if (seed) {
    return buildOffer(provider, seed, 'reference', null);
  }
  return null;
}
