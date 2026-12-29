import { useEffect, useState } from 'react';
import { Clock, Zap } from 'lucide-react';
import { formatINR, type ProductGroup, type ProductOffer, type ProviderId } from '@quicksync/shared';
import { createPlaceholderDataUrl, getStoreTheme, STORE_ORDER, type StoreFilter } from '../lib/theme';
import { AddStepper } from './AddStepper';
import { SourceBadge } from './SourceBadge';

interface ProductCardProps {
  group: ProductGroup;
  activeStore: StoreFilter;
  qtyBySku: Record<string, number>;
  onOpenDetail: (group: ProductGroup) => void;
  onSetQty: (offer: ProductOffer, nextQty: number) => void;
  isBusy?: boolean;
}

export function getActiveOffer(group: ProductGroup, activeStore: StoreFilter): ProductOffer {
  const visibleOffers = group.offers.filter((o) => STORE_ORDER.includes(o.provider));
  if (activeStore !== 'all') {
    const match = visibleOffers.find((o) => o.provider === activeStore);
    if (match) return match;
  }
  const bestVisibleInStock = [...visibleOffers]
    .filter((o) => o.stockStatus !== 'out_of_stock')
    .sort((a, b) => a.sellingPrice - b.sellingPrice)[0];
  return bestVisibleInStock ?? visibleOffers[0] ?? group.bestOffer ?? group.offers[0];
}

function getStockBadge(offer: ProductOffer): { label: string; className: string } {
  if (offer.stockStatus === 'out_of_stock') {
    return {
      label: 'Out of stock',
      className: 'bg-slate-100 text-slate-600 border-slate-200',
    };
  }
  if (offer.stockStatus === 'low_stock' || (offer.availableQty !== null && offer.availableQty <= 4)) {
    return {
      label:
        offer.lowStockLabel ??
        (offer.availableQty !== null ? `Only ${offer.availableQty} left` : 'Low stock'),
      className: 'bg-amber-50 text-amber-800 border-amber-200',
    };
  }
  if (offer.maxPurchasableQty !== null && offer.maxPurchasableQty > 0) {
    return {
      label: `Max ${offer.maxPurchasableQty}`,
      className: 'bg-slate-50 text-slate-600 border-slate-200',
    };
  }
  return {
    label: 'In stock',
    className: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  };
}

export function ProductCard({
  group,
  activeStore,
  qtyBySku,
  onOpenDetail,
  onSetQty,
  isBusy = false,
}: ProductCardProps) {
  const offer = getActiveOffer(group, activeStore);
  const storeTheme = getStoreTheme(offer.provider);
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgError(false);
  }, [offer.imageUrl, group.imageUrl]);

  const skuKey = `${offer.provider}:${offer.externalSkuId}`;
  const currentQty = qtyBySku[skuKey] ?? 0;
  const stockBadge = getStockBadge(offer);

  const offerMap = new Map<ProviderId, ProductOffer>();
  for (const o of group.offers) {
    offerMap.set(o.provider, o);
  }

  const fallbackSrc = createPlaceholderDataUrl(group.name, storeTheme.ctaBg);

  return (
    <article
      className="group relative flex h-full flex-col overflow-hidden rounded-[14px] border border-[#EAE3F2] bg-white shadow-[0_1px_3px_rgba(46,0,82,0.04)] transition hover:border-[#D3C1E8] hover:shadow-[0_6px_16px_rgba(60,0,107,0.09)]"
    >
      {/* Clickable image + title area */}
      <button
        type="button"
        onClick={() => onOpenDetail(group)}
        aria-label={`Compare prices for ${group.name} (${group.packSize})`}
        className="flex flex-1 flex-col text-left focus-visible:outline-offset-[-2px]"
      >
        {/* Thumbnail */}
        <div className="relative aspect-square w-full overflow-hidden border-b border-[#F1F5F9] bg-white">
          {offer.discountPct > 0 && (
            <span
              className="absolute left-2 top-2 z-10 rounded-md bg-[#5B129B] px-1.5 py-0.5 text-[10px] font-extrabold leading-tight tracking-tight text-white shadow-sm"
            >
              {offer.discountPct}% OFF
            </span>
          )}

          <div className="absolute right-1.5 top-1.5 z-10">
            <SourceBadge sourceType={offer.sourceType} compact />
          </div>

          <img
            src={imgError ? fallbackSrc : offer.imageUrl || group.imageUrl || fallbackSrc}
            alt={`${group.name} ${group.packSize}`}
            width={240}
            height={240}
            loading="lazy"
            decoding="async"
            onError={() => setImgError(true)}
            className="h-full w-full object-contain p-2.5 transition-transform duration-300 group-hover:scale-[1.03]"
          />

          {/* ETA micro-pill */}
          <span
            className="absolute bottom-2 left-2 inline-flex items-center gap-0.5 rounded-md bg-[#F6F2FA]/95 px-1.5 py-0.5 text-[10px] font-extrabold uppercase tracking-tight text-[#3C006B] shadow-[0_1px_3px_rgba(46,0,82,0.12)] backdrop-blur-sm"
          >
            {offer.etaMinutes <= 10 ? (
              <Zap className="h-2.5 w-2.5 fill-[#EF1362] text-[#EF1362]" aria-hidden="true" />
            ) : (
              <Clock className="h-2.5 w-2.5 text-[#5B129B]" aria-hidden="true" />
            )}
            {offer.etaMinutes} MINS
          </span>
        </div>

        {/* Details */}
        <div className="flex flex-1 flex-col px-2.5 pt-2 pb-1.5">
          {/* Stock + Best Store hint */}
          <div className="mb-1 flex flex-wrap items-center gap-1">
            <span
              className={`inline-flex items-center rounded border px-1.5 py-[1px] text-[10px] font-semibold leading-tight ${stockBadge.className}`}
            >
              {stockBadge.label}
            </span>
            {activeStore === 'all' && (
              <span
                style={{
                  backgroundColor: storeTheme.softWash,
                  color: storeTheme.ctaTextOnWhite,
                  borderColor: storeTheme.borderTint,
                }}
                className="inline-flex items-center gap-1 rounded border px-1.5 py-[1px] text-[10px] font-bold leading-tight"
              >
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: storeTheme.dotColor }}
                />
                {storeTheme.shortLabel}
              </span>
            )}
          </div>

          {/* 2-line title */}
          <h3 className="font-display line-clamp-2 min-h-[34px] text-[13px] font-bold leading-[1.3] text-[#181818]">
            {group.name}
          </h3>

          {/* Pack size + Unit price */}
          <div className="mt-1 flex items-baseline justify-between gap-1 text-[11px] text-[#5A626D]">
            <span className="truncate font-medium">{offer.packSize}</span>
            <span className="tabular-nums shrink-0 text-[10.5px] font-semibold text-[#66707D]">
              {formatINR(offer.unitPrice)}/{offer.unitLabel}
            </span>
          </div>

          {/* Cross-store mini comparison dots (shown when multiple visible offers exist) */}
          {group.offers.filter((o) => STORE_ORDER.includes(o.provider)).length > 1 && (
            <div className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 rounded-md bg-[#F7F9FB] px-1.5 py-1 text-[10px] font-semibold text-[#4B5563]">
              {STORE_ORDER.map((providerId, idx) => {
                const pOffer = offerMap.get(providerId);
                const t = getStoreTheme(providerId);
                const isSelected = providerId === offer.provider;
                const isCheapest = providerId === getActiveOffer(group, 'all').provider;
                return (
                  <span
                    key={providerId}
                    className={`tabular-nums inline-flex items-center gap-0.5 ${
                      isSelected ? 'font-extrabold text-[#181818]' : 'text-[#616A75]'
                    }`}
                  >
                    {idx > 0 && (
                      <span aria-hidden="true" className="mr-1 text-[#CBD2D9]">
                        •
                      </span>
                    )}
                    <span
                      aria-hidden="true"
                      className="h-1.5 w-1.5 rounded-full"
                      style={{ backgroundColor: t.dotColor }}
                    />
                    <span>{t.badgeLetter}</span>
                    <span className={isCheapest ? 'text-[#0A6E1A]' : ''}>
                      {pOffer
                        ? pOffer.stockStatus === 'out_of_stock'
                          ? 'OOS'
                          : formatINR(pOffer.sellingPrice)
                        : '—'}
                    </span>
                  </span>
                );
              })}
            </div>
          )}
        </div>
      </button>

      {/* Price + Morphing ADD / Stepper Footer */}
      <div className="flex items-center justify-between gap-2 px-2.5 pb-2.5 pt-1">
        <div className="min-w-0 leading-tight">
          <div className="font-display tabular-nums text-[15px] font-extrabold text-[#1C1026]">
            {formatINR(offer.sellingPrice)}
          </div>
          {offer.mrp > offer.sellingPrice && (
            <div className="tabular-nums text-[11px] font-medium text-[#7B7085] line-through">
              {formatINR(offer.mrp)}
            </div>
          )}
          {offer.priceSource && offer.priceSource !== 'live' && (
            <div className="truncate text-[9.5px] font-semibold text-[#5B129B]">
              Sign in to see the current price
            </div>
          )}
        </div>

        <AddStepper
          productName={group.name}
          provider={offer.provider}
          qty={currentQty}
          stockStatus={offer.stockStatus}
          availableQty={offer.availableQty}
          maxPurchasableQty={offer.maxPurchasableQty}
          onChange={(nextQty) => onSetQty(offer, nextQty)}
          disabled={isBusy}
          size="card"
        />
      </div>
    </article>
  );
}
