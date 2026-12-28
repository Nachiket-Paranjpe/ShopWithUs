import { useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import type { ProviderId, StockStatus } from '@quicksync/shared';
import { getStoreTheme } from '../lib/theme';
import { useToast } from './Toast';

interface AddStepperProps {
  productName: string;
  provider: ProviderId;
  qty: number;
  stockStatus: StockStatus;
  availableQty?: number | null;
  maxPurchasableQty?: number | null;
  onChange: (nextQty: number) => void;
  disabled?: boolean;
  fullWidth?: boolean;
  size?: 'card' | 'regular';
}

export function getEffectiveMaxQty(
  availableQty?: number | null,
  maxPurchasableQty?: number | null,
): number | null {
  const caps: number[] = [];
  if (typeof maxPurchasableQty === 'number' && maxPurchasableQty >= 0) {
    caps.push(maxPurchasableQty);
  }
  if (typeof availableQty === 'number' && availableQty >= 0) {
    caps.push(availableQty);
  }
  return caps.length > 0 ? Math.min(...caps) : null;
}

export function AddStepper({
  productName,
  provider,
  qty,
  stockStatus,
  availableQty,
  maxPurchasableQty,
  onChange,
  disabled = false,
  fullWidth = false,
  size = 'card',
}: AddStepperProps) {
  const { showToast } = useToast();
  const theme = getStoreTheme(provider);
  const [popKey, setPopKey] = useState(0);

  const effectiveMax = getEffectiveMaxQty(availableQty, maxPurchasableQty);
  const isOos = stockStatus === 'out_of_stock' || effectiveMax === 0;
  const atCap = effectiveMax !== null && qty >= effectiveMax;

  const triggerPop = () => setPopKey((k) => k + 1);

  if (isOos) {
    return (
      <span
        aria-label={`${productName} is out of stock on ${theme.label}`}
        className={`inline-flex min-h-[44px] items-center justify-center rounded-[10px] border border-slate-200 bg-slate-100 px-3 text-[11px] font-extrabold tracking-wide text-slate-500 uppercase ${
          fullWidth ? 'w-full' : ''
        }`}
      >
        OOS
      </span>
    );
  }

  const handleAdd = () => {
    if (disabled) return;
    triggerPop();
    onChange(1);
  };

  const handleDec = () => {
    if (disabled) return;
    triggerPop();
    onChange(Math.max(0, qty - 1));
  };

  const handleInc = () => {
    if (disabled) return;
    if (atCap && effectiveMax !== null) {
      const reason =
        typeof availableQty === 'number' && availableQty === effectiveMax
          ? `Only ${effectiveMax} left in stock for ${productName}`
          : `Max ${effectiveMax} units allowed per order for ${productName}`;
      showToast(reason, 'warning');
      return;
    }
    triggerPop();
    onChange(qty + 1);
  };

  if (qty <= 0) {
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          handleAdd();
        }}
        disabled={disabled}
        aria-label={`Add ${productName} from ${theme.label} to cart`}
        style={{
          color: theme.ctaTextOnWhite,
          borderColor: theme.ctaBg,
          backgroundColor: theme.softWash,
        }}
        className={`inline-flex min-h-[44px] items-center justify-center rounded-[10px] border-[1.5px] px-4 text-[13px] font-extrabold tracking-wide shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition active:scale-95 disabled:opacity-50 ${
          fullWidth ? 'w-full' : size === 'card' ? 'min-w-[82px]' : 'min-w-[96px]'
        }`}
      >
        ADD
      </button>
    );
  }

  return (
    <div
      key={popKey}
      onClick={(e) => e.stopPropagation()}
      role="group"
      aria-label={`Quantity controls for ${productName} on ${theme.label}`}
      style={{
        backgroundColor: theme.ctaBg,
        color: theme.ctaText,
      }}
      className={`animate-stepper-pop inline-flex min-h-[44px] items-center justify-between overflow-hidden rounded-[10px] shadow-sm ${
        fullWidth ? 'w-full' : size === 'card' ? 'min-w-[112px]' : 'min-w-[120px]'
      }`}
    >
      <button
        type="button"
        onClick={handleDec}
        disabled={disabled}
        aria-label={`Decrease quantity of ${productName} on ${theme.label}`}
        className="flex h-[44px] min-w-[44px] flex-1 items-center justify-center transition hover:bg-black/10 active:bg-black/20 disabled:opacity-50"
      >
        <Minus className="h-4 w-4 stroke-[2.6]" aria-hidden="true" />
      </button>
      <span
        aria-live="polite"
        className="tabular-nums flex min-w-[24px] select-none items-center justify-center text-[13px] font-extrabold"
      >
        {qty}
      </span>
      <button
        type="button"
        onClick={handleInc}
        disabled={disabled}
        aria-disabled={atCap}
        aria-label={
          atCap && effectiveMax !== null
            ? `Maximum quantity ${effectiveMax} reached for ${productName}`
            : `Increase quantity of ${productName} on ${theme.label}`
        }
        className={`flex h-[44px] min-w-[44px] flex-1 items-center justify-center transition active:bg-black/20 disabled:opacity-50 ${
          atCap ? 'cursor-not-allowed bg-black/15 opacity-60' : 'hover:bg-black/10'
        }`}
      >
        <Plus className="h-4 w-4 stroke-[2.6]" aria-hidden="true" />
      </button>
    </div>
  );
}
