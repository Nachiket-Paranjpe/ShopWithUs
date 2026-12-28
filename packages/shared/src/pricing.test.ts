import { describe, expect, it } from 'vitest';
import {
  clampQuantity,
  computeBill,
  computeDiscountPct,
  computeUnitPrice,
  parsePackSize,
} from './pricing.js';

describe('parsePackSize', () => {
  it('parses volume in ml', () => {
    expect(parsePackSize('500 ml')).toEqual({
      baseAmount: 500,
      baseUnit: 'ml',
      displayUnit: '500 ml',
      priceUnitLabel: '100 ml',
    });
  });

  it('parses weight in kg and normalizes to grams', () => {
    expect(parsePackSize('1 kg')).toEqual({
      baseAmount: 1000,
      baseUnit: 'g',
      displayUnit: '1 kg',
      priceUnitLabel: '100 g',
    });
  });

  it('parses multipacks like 2 x 200 g', () => {
    expect(parsePackSize('2 x 200 g')).toEqual({
      baseAmount: 400,
      baseUnit: 'g',
      displayUnit: '400 g',
      priceUnitLabel: '100 g',
    });
  });

  it('parses dozen as 12 pcs', () => {
    expect(parsePackSize('1 dozen')).toEqual({
      baseAmount: 12,
      baseUnit: 'pc',
      displayUnit: '12 pcs',
      priceUnitLabel: 'pc',
    });
  });

  it('falls back to 1 pc for unknown formats', () => {
    expect(parsePackSize('family pack')).toEqual({
      baseAmount: 1,
      baseUnit: 'pc',
      displayUnit: 'family pack',
      priceUnitLabel: 'pc',
    });
  });
});

describe('computeUnitPrice', () => {
  it('normalizes ml packs to per 100 ml', () => {
    expect(computeUnitPrice(34, '500 ml')).toEqual({
      unitPrice: 6.8,
      unitLabel: '100 ml',
    });
  });

  it('normalizes kg and multipack g packs to per 100 g', () => {
    expect(computeUnitPrice(75, '1 kg')).toEqual({
      unitPrice: 7.5,
      unitLabel: '100 g',
    });
    expect(computeUnitPrice(65, '2 x 200 g')).toEqual({
      unitPrice: 16.3,
      unitLabel: '100 g',
    });
  });

  it('normalizes dozen and fallback packs to per pc', () => {
    expect(computeUnitPrice(96, '1 dozen')).toEqual({
      unitPrice: 8,
      unitLabel: 'pc',
    });
    expect(computeUnitPrice(50, 'bundle')).toEqual({
      unitPrice: 50,
      unitLabel: 'pc',
    });
  });
});

describe('computeDiscountPct', () => {
  it('computes rounded discount percentage for normal MRP > sellingPrice', () => {
    expect(computeDiscountPct(100, 75)).toBe(25);
    expect(computeDiscountPct(150, 128)).toBe(15);
  });

  it('returns 0 when MRP is zero or negative', () => {
    expect(computeDiscountPct(0, 50)).toBe(0);
    expect(computeDiscountPct(-10, 50)).toBe(0);
  });

  it('returns 0 when sellingPrice is greater than or equal to MRP', () => {
    expect(computeDiscountPct(80, 80)).toBe(0);
    expect(computeDiscountPct(80, 95)).toBe(0);
  });
});

describe('computeBill', () => {
  it('returns zeroed fees for an empty cart', () => {
    expect(computeBill('blinkit', [])).toEqual({
      itemTotal: 0,
      mrpTotal: 0,
      itemSavings: 0,
      deliveryFee: 0,
      freeDeliveryThreshold: 199,
      amountToFreeDelivery: 199,
      handlingFee: 0,
      smallCartFee: 0,
      gstEstimate: 0,
      grandTotal: 0,
    });
  });

  it('charges small-cart, delivery, handling fees and 18% GST below small-cart threshold', () => {
    const bill = computeBill('blinkit', [{ qty: 1, sellingPrice: 50, mrp: 60 }]);
    expect(bill).toEqual({
      itemTotal: 50,
      mrpTotal: 60,
      itemSavings: 10,
      deliveryFee: 25,
      freeDeliveryThreshold: 199,
      amountToFreeDelivery: 149,
      handlingFee: 5,
      smallCartFee: 20,
      gstEstimate: 9,
      grandTotal: 109,
    });
  });

  it('drops small-cart fee while keeping delivery fee below free-delivery threshold', () => {
    const bill = computeBill('zepto', [{ qty: 1, sellingPrice: 120, mrp: 150 }]);
    expect(bill).toEqual({
      itemTotal: 120,
      mrpTotal: 150,
      itemSavings: 30,
      deliveryFee: 29,
      freeDeliveryThreshold: 199,
      amountToFreeDelivery: 79,
      handlingFee: 7,
      smallCartFee: 0,
      gstEstimate: 6.48,
      grandTotal: 162.48,
    });
  });

  it('unlocks free delivery at or above provider threshold', () => {
    const bill = computeBill('zepto', [{ qty: 2, sellingPrice: 100, mrp: 120 }]);
    expect(bill).toEqual({
      itemTotal: 200,
      mrpTotal: 240,
      itemSavings: 40,
      deliveryFee: 0,
      freeDeliveryThreshold: 199,
      amountToFreeDelivery: 0,
      handlingFee: 7,
      smallCartFee: 0,
      gstEstimate: 1.26,
      grandTotal: 208.26,
    });
  });

  it('rounds fractional totals and clamps mrpTotal when mrp < sellingPrice', () => {
    const bill = computeBill('blinkit', [{ qty: 3, sellingPrice: 33.33, mrp: 30 }]);
    expect(bill.itemTotal).toBe(99.99);
    expect(bill.mrpTotal).toBe(99.99);
    expect(bill.itemSavings).toBe(0);
    expect(bill.gstEstimate).toBe(5.4);
    expect(bill.grandTotal).toBe(135.39);
  });
});

describe('clampQuantity', () => {
  it('returns 0 uncapped for zero or negative requests', () => {
    expect(clampQuantity(0, 5, 10, 'in_stock')).toEqual({
      qty: 0,
      capped: false,
      reason: null,
    });
    expect(clampQuantity(-3, 5, 10, 'in_stock')).toEqual({
      qty: 0,
      capped: false,
      reason: null,
    });
  });

  it('caps out_of_stock items to 0', () => {
    expect(clampQuantity(2, 5, 10, 'out_of_stock')).toEqual({
      qty: 0,
      capped: true,
      reason: 'Currently out of stock',
    });
  });

  it('enforces maxPurchasableQty cap when tighter than availableQty', () => {
    expect(clampQuantity(6, 3, 10, 'in_stock')).toEqual({
      qty: 3,
      capped: true,
      reason: 'Max 3 units allowed per order',
    });
  });

  it('enforces availableQty cap when tighter than maxPurchasableQty', () => {
    expect(clampQuantity(5, 6, 2, 'low_stock')).toEqual({
      qty: 2,
      capped: true,
      reason: 'Only 2 left in stock',
    });
  });

  it('allows requested quantity within caps', () => {
    expect(clampQuantity(2, 5, 10, 'in_stock')).toEqual({
      qty: 2,
      capped: false,
      reason: null,
    });
  });
});
