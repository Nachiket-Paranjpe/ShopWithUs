import { useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Info,
  ListChecks,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Trash2,
  Truck,
} from 'lucide-react';
import {
  formatINR,
  type DraftCartItem,
  type ProviderCartGroup,
  type ProviderId,
} from '@quicksync/shared';
import { createPlaceholderDataUrl, formatRelativeTime, getStoreTheme } from '../lib/theme';
import { AddStepper } from './AddStepper';
import { SourceBadge } from './SourceBadge';

interface CartSyncViewProps {
  providers: ProviderCartGroup[];
  onSetCartQty: (provider: ProviderId, externalSkuId: string, nextQty: number, name: string) => void;
  onClearStore: (provider: ProviderId) => void;
  onReviewAndSync: (group: ProviderCartGroup) => void;
  onGoShop: () => void;
  isBusy?: boolean;
}

function CartItemThumb({ item, color }: { item: DraftCartItem; color: string }) {
  const [err, setErr] = useState(false);
  const fallback = createPlaceholderDataUrl(item.name, color);
  return (
    <div className="h-16 w-16 shrink-0 overflow-hidden rounded-lg border border-[#EBEBEB] bg-[#F7F9FB] p-1">
      <img
        src={err ? fallback : item.imageUrl || fallback}
        alt={`${item.name} ${item.packSize}`}
        loading="lazy"
        onError={() => setErr(true)}
        className="h-full w-full object-contain"
      />
    </div>
  );
}

export function CartSyncView({
  providers,
  onSetCartQty,
  onClearStore,
  onReviewAndSync,
  onGoShop,
  isBusy = false,
}: CartSyncViewProps) {
  const [confirmClearProvider, setConfirmClearProvider] = useState<ProviderId | null>(null);
  const activeGroups = providers.filter((p) => p.items.length > 0);

  if (activeGroups.length === 0) {
    return (
      <div className="mx-auto max-w-md px-4 py-14 text-center">
        <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-emerald-50 text-[#0C831F]">
          <ShoppingBag className="h-8 w-8" aria-hidden="true" />
        </div>
        <h2 className="font-display mt-4 text-lg font-extrabold text-[#181818]">
          Your draft carts are empty
        </h2>
        <p className="mt-1.5 text-sm text-[#5A626D]">
          Add live items from Zepto to review fees, savings, and sync straight to your Zepto cart.
        </p>
        <button
          type="button"
          onClick={onGoShop}
          className="mt-5 inline-flex min-h-[48px] items-center justify-center rounded-xl bg-[#0C831F] px-6 text-sm font-extrabold text-white shadow-sm transition hover:bg-[#096B19]"
        >
          Browse Groceries
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4 px-3 py-3 pb-8 sm:px-4">
      <div className="flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-[#F7FFF9] px-3.5 py-2.5 text-xs text-emerald-950">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#0C831F]" aria-hidden="true" />
        <p className="leading-relaxed">
          Changes stay in your cart until you tap{' '}
          <strong>Review &amp; Checkout</strong> and confirm.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {activeGroups.map((group) => {
          const theme = getStoreTheme(group.provider);
          const bill = group.bill;
          const freeUnlocked = bill.amountToFreeDelivery <= 0;
          const freePct = Math.min(
            100,
            Math.max(4, Math.round((bill.itemTotal / Math.max(1, bill.freeDeliveryThreshold)) * 100)),
          );
          const isDeepLink = !group.meta.supportsLiveMcpCartSync;
          const totalUnits = group.items.reduce((s, item) => s + item.qty, 0);
          const storeSource = group.items[0]?.sourceType ?? 'live_mcp';
          const legacyItemCount =
            group.provider === 'zepto' && group.connectionStatus === 'connected'
              ? group.items.filter(
                  (i) => !i.externalMeta?.productVariantId || !i.externalMeta?.storeProductId,
                ).length
              : 0;

          return (
            <section
              key={group.provider}
              aria-label={`${theme.label} cart`}
              className="flex flex-col overflow-hidden rounded-[14px] border border-[#EBEBEB] bg-white shadow-[0_2px_8px_rgba(16,24,40,0.04)]"
            >
              {/* Store Card Header */}
              <div
                style={{
                  backgroundColor: theme.headerBg,
                  color: theme.headerText,
                }}
                className="flex items-center justify-between gap-2 px-3.5 py-3"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-display text-[16px] font-extrabold">{theme.label}</h3>
                    <span
                      style={{ backgroundColor: theme.headerChipBg, color: theme.headerText }}
                      className="rounded-full px-2 py-0.5 text-[10.5px] font-bold"
                    >
                      {totalUnits} {totalUnits === 1 ? 'item' : 'items'}
                    </span>
                  </div>
                  <div
                    style={{ color: theme.headerSubText }}
                    className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] font-semibold"
                  >
                    <span className="inline-flex items-center gap-1">
                      <Clock className="h-3 w-3" aria-hidden="true" />
                      {group.meta.baseEtaMinutes} mins
                    </span>
                    <span>•</span>
                    <span>Last sync: {formatRelativeTime(group.lastSyncedAt)}</span>
                  </div>
                </div>

                {confirmClearProvider === group.provider ? (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        onClearStore(group.provider);
                        setConfirmClearProvider(null);
                      }}
                      className="min-h-[40px] rounded-lg bg-rose-600 px-2.5 text-xs font-extrabold text-white shadow"
                    >
                      Clear
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmClearProvider(null)}
                      style={{ backgroundColor: theme.headerChipBg, color: theme.headerText }}
                      className="min-h-[40px] rounded-lg px-2 text-xs font-bold"
                    >
                      Keep
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClearProvider(group.provider)}
                    aria-label={`Clear ${theme.label} cart`}
                    style={{ backgroundColor: theme.headerChipBg, color: theme.headerText }}
                    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition hover:brightness-95"
                  >
                    <Trash2 className="h-4.5 w-4.5" />
                  </button>
                )}
              </div>

              {/* Capability + Source strip */}
              <div
                className={`flex items-start gap-2 border-b px-3.5 py-2 text-[11.5px] ${
                  isDeepLink
                    ? 'border-amber-200 bg-amber-50/90 text-amber-950'
                    : 'border-[#F1F3F5] bg-[#F8FAFC] text-[#374151]'
                }`}
              >
                {isDeepLink ? (
                  <ListChecks className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700" aria-hidden="true" />
                ) : (
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#0C831F]" aria-hidden="true" />
                )}
                <div className="min-w-0 flex-1 leading-snug">
                  {isDeepLink ? (
                    <span>
                      <strong>Deep-link checklist handoff</strong> — Blinkit has no public
                      write-cart API.
                    </span>
                  ) : (
                    <span>
                      <strong>MCP Cart Sync ready</strong> — explicit approval required before
                      writing.
                    </span>
                  )}
                </div>
                <SourceBadge sourceType={storeSource} compact />
              </div>

              {legacyItemCount > 0 && (
                <div className="flex items-start justify-between gap-2 border-b border-amber-200 bg-amber-50 px-3.5 py-2 text-[11.5px] text-amber-950">
                  <p className="leading-snug">
                    <strong>{legacyItemCount} item{legacyItemCount === 1 ? '' : 's'} missing live IDs:</strong>{' '}
                    Clear this draft cart and re-add items from the live Zepto catalog before syncing.
                  </p>
                  <button
                    type="button"
                    onClick={() => onClearStore(group.provider)}
                    className="shrink-0 rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-bold text-amber-900 hover:bg-amber-100"
                  >
                    Clear
                  </button>
                </div>
              )}

              {/* Free Delivery progress bar */}
              <div className="border-b border-[#F1F3F5] px-3.5 py-2.5">
                <div className="flex items-center justify-between gap-2 text-xs font-bold">
                  <span className="inline-flex items-center gap-1.5 text-[#181818]">
                    {freeUnlocked ? (
                      <>
                        <Sparkles className="h-4 w-4 text-emerald-600" aria-hidden="true" />
                        <span className="text-emerald-800">You unlocked FREE delivery!</span>
                      </>
                    ) : (
                      <>
                        <Truck className="h-4 w-4 text-[#5A626D]" aria-hidden="true" />
                        <span>
                          Add <span className="tabular-nums">{formatINR(bill.amountToFreeDelivery)}</span>{' '}
                          more for FREE delivery
                        </span>
                      </>
                    )}
                  </span>
                  <span className="tabular-nums text-[11px] font-semibold text-[#5A626D]">
                    {formatINR(bill.freeDeliveryThreshold)}
                  </span>
                </div>
                <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-[#ECEFF2]">
                  <div
                    style={{
                      width: `${freePct}%`,
                      backgroundColor: freeUnlocked ? '#0C831F' : theme.ctaBg,
                    }}
                    className="h-full rounded-full transition-all duration-300"
                  />
                </div>
              </div>

              {/* Item Rows */}
              <ul className="divide-y divide-[#F1F3F5] px-3.5">
                {group.items.map((item) => (
                  <li
                    key={`${item.provider}:${item.externalSkuId}`}
                    className="flex items-center gap-3 py-3"
                  >
                    <CartItemThumb item={item} color={theme.ctaBg} />

                    <div className="min-w-0 flex-1">
                      <p className="line-clamp-2 text-[13px] font-bold leading-snug text-[#181818]">
                        {item.name}
                      </p>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-[#5A626D]">
                        <span>{item.packSize}</span>
                        {item.lowStockLabel && (
                          <span className="rounded bg-amber-50 px-1.5 py-[1px] font-semibold text-amber-800 border border-amber-200">
                            {item.lowStockLabel}
                          </span>
                        )}
                        {!item.lowStockLabel && item.maxPurchasableQty !== null && (
                          <span className="rounded bg-slate-100 px-1.5 py-[1px] font-semibold text-slate-600">
                            Max {item.maxPurchasableQty}
                          </span>
                        )}
                      </div>
                      <div className="mt-1 flex items-baseline gap-1.5">
                        <span className="tabular-nums text-[13.5px] font-extrabold text-[#181818]">
                          {formatINR(item.snapshotPrice * item.qty)}
                        </span>
                        {item.mrp > item.snapshotPrice && (
                          <span className="tabular-nums text-[11px] text-[#767E8A] line-through">
                            {formatINR(item.mrp * item.qty)}
                          </span>
                        )}
                      </div>
                    </div>

                    <AddStepper
                      productName={item.name}
                      provider={item.provider}
                      qty={item.qty}
                      stockStatus={item.stockStatus}
                      maxPurchasableQty={item.maxPurchasableQty}
                      onChange={(nextQty) =>
                        onSetCartQty(item.provider, item.externalSkuId, nextQty, item.name)
                      }
                      disabled={isBusy}
                      size="card"
                    />
                  </li>
                ))}
              </ul>

              {/* Bill Details Card */}
              <div className="mt-auto border-t border-[#EBEBEB] bg-[#FAFBFC] px-3.5 py-3">
                <h4 className="font-display mb-2 text-xs font-extrabold uppercase tracking-wider text-[#5A626D]">
                  Bill Details
                </h4>

                {bill.itemSavings > 0 && (
                  <div className="mb-2.5 flex items-center justify-between rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs font-bold text-blue-800">
                    <span>Total MRP Savings</span>
                    <span className="tabular-nums">−{formatINR(bill.itemSavings)}</span>
                  </div>
                )}

                <dl className="space-y-1.5 text-xs text-[#4B5563]">
                  <div className="flex justify-between">
                    <dt>Item Total</dt>
                    <dd className="tabular-nums font-semibold text-[#181818]">
                      {formatINR(bill.itemTotal)}
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt>Handling Fee</dt>
                    <dd className="tabular-nums font-semibold text-[#181818]">
                      {formatINR(bill.handlingFee)}
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt>Delivery Fee</dt>
                    <dd className="tabular-nums font-semibold text-[#181818]">
                      {bill.deliveryFee === 0 ? (
                        <span className="font-extrabold text-emerald-700">FREE</span>
                      ) : (
                        formatINR(bill.deliveryFee)
                      )}
                    </dd>
                  </div>
                  {bill.smallCartFee > 0 && (
                    <div className="flex justify-between">
                      <dt className="inline-flex items-center gap-1">
                        Small Cart Fee
                        <Info className="h-3 w-3 text-[#767E8A]" aria-hidden="true" />
                      </dt>
                      <dd className="tabular-nums font-semibold text-[#181818]">
                        {formatINR(bill.smallCartFee)}
                      </dd>
                    </div>
                  )}
                  <div className="flex justify-between">
                    <dt>GST Est. (18% on fees)</dt>
                    <dd className="tabular-nums font-semibold text-[#181818]">
                      {formatINR(bill.gstEstimate)}
                    </dd>
                  </div>
                </dl>

                <div className="mt-2.5 flex items-center justify-between border-t border-[#E2E8F0] pt-2.5">
                  <span className="font-display text-sm font-extrabold text-[#181818]">To Pay</span>
                  <span className="font-display tabular-nums text-[17px] font-extrabold text-[#181818]">
                    {formatINR(bill.grandTotal)}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => onReviewAndSync(group)}
                  style={{
                    backgroundColor: theme.ctaBg,
                    color: theme.ctaText,
                  }}
                  className="mt-3 flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl px-4 text-sm font-extrabold shadow-sm transition hover:brightness-95 active:scale-[0.99]"
                >
                  <ShieldCheck className="h-4.5 w-4.5" aria-hidden="true" />
                  Review &amp; Checkout
                </button>
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
