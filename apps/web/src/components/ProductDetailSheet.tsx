import { useState } from 'react';
import { Clock, ExternalLink, Sparkles, X, Zap } from 'lucide-react';
import { formatINR, type ProductGroup, type ProductOffer } from '@quicksync/shared';
import { createPlaceholderDataUrl, getStoreTheme, STORE_ORDER } from '../lib/theme';
import { useDialogFocusTrap } from '../lib/focusTrap';
import { AddStepper } from './AddStepper';
import { SourceBadge } from './SourceBadge';

interface ProductDetailSheetProps {
  group: ProductGroup | null;
  qtyBySku: Record<string, number>;
  onClose: () => void;
  onSetQty: (offer: ProductOffer, nextQty: number) => void;
  isBusy?: boolean;
}

export function ProductDetailSheet({
  group,
  qtyBySku,
  onClose,
  onSetQty,
  isBusy = false,
}: ProductDetailSheetProps) {
  const containerRef = useDialogFocusTrap(Boolean(group), onClose);
  const [imgError, setImgError] = useState(false);

  if (!group) return null;

  const sortedOffers = group.offers
    .filter((o) => STORE_ORDER.includes(o.provider))
    .sort((a, b) => {
      const aOos = a.stockStatus === 'out_of_stock' ? 1 : 0;
      const bOos = b.stockStatus === 'out_of_stock' ? 1 : 0;
      if (aOos !== bOos) return aOos - bOos;
      return a.sellingPrice - b.sellingPrice;
    });

  const bestInStock = sortedOffers.find((o) => o.stockStatus !== 'out_of_stock');
  const fallbackSrc = createPlaceholderDataUrl(group.name, '#0C831F');

  return (
    <div
      className="animate-backdrop-fade fixed inset-0 z-50 flex items-end justify-center bg-black/45 backdrop-blur-[2px] sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        ref={containerRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="product-detail-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="animate-sheet-up flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-t-[20px] bg-white shadow-2xl sm:rounded-[20px]"
      >
        {/* Drag handle on mobile */}
        <div className="flex justify-center pt-2.5 sm:hidden" aria-hidden="true">
          <span className="h-1 w-10 rounded-full bg-slate-300" />
        </div>

        {/* Header */}
        <div className="flex items-start gap-3 border-b border-[#EBEBEB] px-4 pb-3.5 pt-3">
          <div className="h-20 w-20 shrink-0 overflow-hidden rounded-xl border border-[#EBEBEB] bg-[#F7F9FB] p-1.5">
            <img
              src={imgError ? fallbackSrc : group.imageUrl || fallbackSrc}
              alt={`${group.name} ${group.packSize}`}
              onError={() => setImgError(true)}
              className="h-full w-full object-contain"
            />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-bold uppercase tracking-wider text-[#5A626D]">
              {group.brand} · {group.category}
            </p>
            <h2
              id="product-detail-title"
              className="font-display mt-0.5 text-[17px] font-extrabold leading-snug text-[#181818]"
            >
              {group.name}
            </h2>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-[#5A626D]">
              <span className="rounded-md bg-[#F4F6F8] px-2 py-0.5 font-semibold text-[#181818]">
                {group.packSize}
              </span>
              <span className="tabular-nums font-medium">
                Best unit: {formatINR(group.unitPriceBest.price)}/{group.unitPriceBest.unitLabel}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close product comparison"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#F4F6F8] text-[#181818] transition hover:bg-slate-200"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Side-by-side store rows */}
        <div className="overflow-y-auto px-4 py-3.5 pb-safe">
          <div className="mb-2.5 flex items-center justify-between">
            <h3 className="font-display text-xs font-extrabold uppercase tracking-wider text-[#5A626D]">
              Compare across {sortedOffers.length} stores
            </h3>
            <span className="text-[11px] font-medium text-[#66707D]">
              Add to any store independently
            </span>
          </div>

          <div className="space-y-3">
            {sortedOffers.map((offer) => {
              const theme = getStoreTheme(offer.provider);
              const skuKey = `${offer.provider}:${offer.externalSkuId}`;
              const currentQty = qtyBySku[skuKey] ?? 0;
              const isBest =
                bestInStock &&
                offer.provider === bestInStock.provider &&
                offer.externalSkuId === bestInStock.externalSkuId;

              const stockText =
                offer.stockStatus === 'out_of_stock'
                  ? 'Out of stock'
                  : offer.lowStockLabel
                    ? offer.lowStockLabel
                    : offer.availableQty !== null && offer.availableQty <= 5
                      ? `Only ${offer.availableQty} left`
                      : offer.maxPurchasableQty !== null
                        ? `Max ${offer.maxPurchasableQty} per order`
                        : 'In stock';

              return (
                <div
                  key={`${offer.provider}:${offer.externalSkuId}`}
                  style={{
                    borderColor: isBest ? theme.ctaBg : '#EBEBEB',
                    backgroundColor: isBest ? theme.softWash : '#FFFFFF',
                  }}
                  className="rounded-xl border p-3 shadow-[0_1px_2px_rgba(16,24,40,0.03)]"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          aria-hidden="true"
                          className="h-2.5 w-2.5 rounded-full"
                          style={{ backgroundColor: theme.dotColor }}
                        />
                        <span className="font-display text-[14px] font-extrabold text-[#181818]">
                          {theme.label}
                        </span>
                        {isBest && (
                          <span
                            style={{
                              backgroundColor: theme.ctaBg,
                              color: theme.ctaText,
                            }}
                            className="inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wide"
                          >
                            <Sparkles className="h-2.5 w-2.5" aria-hidden="true" />
                            Best Price
                          </span>
                        )}
                        <SourceBadge sourceType={offer.sourceType} compact />
                      </div>

                      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] font-medium text-[#5A626D]">
                        <span className="inline-flex items-center gap-1 font-semibold text-[#181818]">
                          {offer.etaMinutes <= 10 ? (
                            <Zap className="h-3 w-3 fill-[#0C831F] text-[#0C831F]" aria-hidden="true" />
                          ) : (
                            <Clock className="h-3 w-3 text-slate-500" aria-hidden="true" />
                          )}
                          {offer.etaMinutes} mins
                        </span>
                        <span
                          className={
                            offer.stockStatus === 'low_stock'
                              ? 'font-semibold text-amber-800'
                              : offer.stockStatus === 'out_of_stock'
                                ? 'font-semibold text-slate-500'
                                : 'text-[#5A626D]'
                          }
                        >
                          {stockText}
                        </span>
                        <span className="tabular-nums">
                          {formatINR(offer.unitPrice)}/{offer.unitLabel}
                        </span>
                      </div>
                    </div>

                    <div className="shrink-0 text-right">
                      <div className="font-display tabular-nums text-[17px] font-extrabold text-[#181818]">
                        {formatINR(offer.sellingPrice)}
                      </div>
                      <div className="flex items-center justify-end gap-1.5">
                        {offer.mrp > offer.sellingPrice && (
                          <span className="tabular-nums text-[11px] text-[#767E8A] line-through">
                            {formatINR(offer.mrp)}
                          </span>
                        )}
                        {offer.discountPct > 0 && (
                          <span className="text-[11px] font-bold text-[#2563EB]">
                            {offer.discountPct}% off
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="mt-3 flex items-center justify-between gap-2 pt-2.5 border-t border-black/5">
                    <a
                      href={offer.deepLinkUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg px-2 text-xs font-semibold text-[#4B5563] transition hover:bg-black/5 hover:text-[#181818]"
                    >
                      <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                      Open {theme.shortLabel}
                    </a>

                    <AddStepper
                      productName={group.name}
                      provider={offer.provider}
                      qty={currentQty}
                      stockStatus={offer.stockStatus}
                      availableQty={offer.availableQty}
                      maxPurchasableQty={offer.maxPurchasableQty}
                      onChange={(nextQty) => onSetQty(offer, nextQty)}
                      disabled={isBusy}
                      size="regular"
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
