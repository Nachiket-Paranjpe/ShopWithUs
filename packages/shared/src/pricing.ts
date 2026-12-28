import { BillBreakdown, ProviderId, PROVIDER_META } from './types.js';

export interface ParsedPack {
  baseAmount: number;
  baseUnit: 'g' | 'ml' | 'pc';
  displayUnit: string;
  priceUnitLabel: string;
}

/**
 * Parses common Indian grocery pack sizes (e.g., "500 ml", "1 kg", "2 x 200 g", "12 pcs")
 * into normalized base units for apples-to-apples unit-price comparison.
 */
export function parsePackSize(packSize: string): ParsedPack {
  const cleaned = packSize.trim().toLowerCase();

  // Handle multipacks like "2 x 500 ml" or "4x100g"
  const multiMatch = cleaned.match(/^(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)\s*(kg|g|gm|gms|l|ltr|litre|litres|ml|pc|pcs|pack|packs|unit|units|dozen|dz)\b/);
  if (multiMatch) {
    const count = parseFloat(multiMatch[1]);
    const each = parseFloat(multiMatch[2]);
    return normalizeUnit(count * each, multiMatch[3]);
  }

  const singleMatch = cleaned.match(/(\d+(?:\.\d+)?)\s*(kg|g|gm|gms|l|ltr|litre|litres|ml|pc|pcs|pack|packs|unit|units|dozen|dz)\b/);
  if (singleMatch) {
    return normalizeUnit(parseFloat(singleMatch[1]), singleMatch[2]);
  }

  return {
    baseAmount: 1,
    baseUnit: 'pc',
    displayUnit: packSize,
    priceUnitLabel: 'pc',
  };
}

function normalizeUnit(amount: number, rawUnit: string): ParsedPack {
  const safeAmount = amount > 0 ? amount : 1;
  switch (rawUnit) {
    case 'kg':
      return { baseAmount: safeAmount * 1000, baseUnit: 'g', displayUnit: `${safeAmount} kg`, priceUnitLabel: '100 g' };
    case 'g':
    case 'gm':
    case 'gms':
      return { baseAmount: safeAmount, baseUnit: 'g', displayUnit: `${safeAmount} g`, priceUnitLabel: '100 g' };
    case 'l':
    case 'ltr':
    case 'litre':
    case 'litres':
      return { baseAmount: safeAmount * 1000, baseUnit: 'ml', displayUnit: `${safeAmount} L`, priceUnitLabel: '100 ml' };
    case 'ml':
      return { baseAmount: safeAmount, baseUnit: 'ml', displayUnit: `${safeAmount} ml`, priceUnitLabel: '100 ml' };
    case 'dozen':
    case 'dz':
      return { baseAmount: safeAmount * 12, baseUnit: 'pc', displayUnit: `${safeAmount * 12} pcs`, priceUnitLabel: 'pc' };
    default:
      return { baseAmount: safeAmount, baseUnit: 'pc', displayUnit: `${safeAmount} pcs`, priceUnitLabel: 'pc' };
  }
}

export function computeUnitPrice(sellingPrice: number, packSize: string): { unitPrice: number; unitLabel: string } {
  const parsed = parsePackSize(packSize);
  if (parsed.baseUnit === 'g' || parsed.baseUnit === 'ml') {
    const per100 = (sellingPrice / parsed.baseAmount) * 100;
    return {
      unitPrice: Math.round(per100 * 10) / 10,
      unitLabel: parsed.priceUnitLabel,
    };
  }
  const perPc = sellingPrice / parsed.baseAmount;
  return {
    unitPrice: Math.round(perPc * 10) / 10,
    unitLabel: 'pc',
  };
}

export function computeDiscountPct(mrp: number, sellingPrice: number): number {
  if (mrp <= 0 || sellingPrice >= mrp) return 0;
  return Math.round(((mrp - sellingPrice) / mrp) * 100);
}

export function computeBill(
  provider: ProviderId,
  lines: Array<{ qty: number; sellingPrice: number; mrp: number }>,
): BillBreakdown {
  const meta = PROVIDER_META[provider];
  const itemTotal = round2(lines.reduce((sum, l) => sum + l.sellingPrice * l.qty, 0));
  const mrpTotal = round2(lines.reduce((sum, l) => sum + Math.max(l.mrp, l.sellingPrice) * l.qty, 0));
  const itemSavings = round2(Math.max(0, mrpTotal - itemTotal));

  if (itemTotal <= 0) {
    return {
      itemTotal: 0,
      mrpTotal: 0,
      itemSavings: 0,
      deliveryFee: 0,
      freeDeliveryThreshold: meta.freeDeliveryThreshold,
      amountToFreeDelivery: meta.freeDeliveryThreshold,
      handlingFee: 0,
      smallCartFee: 0,
      gstEstimate: 0,
      grandTotal: 0,
    };
  }

  const deliveryFee = itemTotal >= meta.freeDeliveryThreshold ? 0 : meta.baseDeliveryFee;
  const amountToFreeDelivery = round2(Math.max(0, meta.freeDeliveryThreshold - itemTotal));
  const smallCartFee = itemTotal < meta.smallCartThreshold ? meta.smallCartFee : 0;
  const handlingFee = meta.handlingFee;
  // GST estimate shown transparently on service fees (18%)
  const gstEstimate = round2((deliveryFee + handlingFee + smallCartFee) * 0.18);
  const grandTotal = round2(itemTotal + deliveryFee + handlingFee + smallCartFee + gstEstimate);

  return {
    itemTotal,
    mrpTotal,
    itemSavings,
    deliveryFee,
    freeDeliveryThreshold: meta.freeDeliveryThreshold,
    amountToFreeDelivery,
    handlingFee,
    smallCartFee,
    gstEstimate,
    grandTotal,
  };
}

export function formatINR(amount: number): string {
  const rounded = Math.round(amount * 100) / 100;
  const isWhole = Number.isInteger(rounded);
  return `₹${isWhole ? rounded : rounded.toFixed(2)}`;
}

export function clampQuantity(
  requestedQty: number,
  maxPurchasableQty: number | null,
  availableQty: number | null,
  stockStatus: 'in_stock' | 'low_stock' | 'out_of_stock',
): { qty: number; capped: boolean; reason: string | null } {
  if (requestedQty <= 0) {
    return { qty: 0, capped: false, reason: null };
  }
  if (stockStatus === 'out_of_stock') {
    return { qty: 0, capped: true, reason: 'Currently out of stock' };
  }
  const hardLimits: number[] = [];
  if (typeof maxPurchasableQty === 'number' && maxPurchasableQty >= 0) hardLimits.push(maxPurchasableQty);
  if (typeof availableQty === 'number' && availableQty >= 0) hardLimits.push(availableQty);

  if (hardLimits.length > 0) {
    const cap = Math.min(...hardLimits);
    if (requestedQty > cap) {
      return {
        qty: cap,
        capped: true,
        reason:
          typeof availableQty === 'number' && availableQty === cap
            ? `Only ${cap} left in stock`
            : `Max ${cap} units allowed per order`,
      };
    }
  }
  return { qty: requestedQty, capped: false, reason: null };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
