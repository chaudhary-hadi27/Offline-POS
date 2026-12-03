'use strict';

/**
 * Shared discount helpers used by both the POS (newOrder.js) and the
 * backend (orders.js). Keeping the logic in one place means the UI
 * preview and the saved receipt always agree.
 *
 * Discount order:
 *   1. Apply item-level discounts  → item net prices
 *   2. Sum item nets               → discounted subtotal
 *   3. Apply order-level discount  → final subtotal
 *   4. Tax on final subtotal
 *   5. + delivery fee (untaxed)
 */

/**
 * Validate a discount value. Returns an error message string on failure,
 * or null when valid.
 *
 * @param {'flat'|'percent'} type
 * @param {number} value
 * @param {number} baseAmount  The amount the discount would apply to.
 */
export function validateDiscount(type, value, baseAmount) {
  if (value === '' || value === null || value === undefined) return null; // empty = no discount
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return 'Discount must be a positive number.';
  if (type === 'percent' && n > 100) return 'Percentage discount cannot exceed 100%.';
  if (type === 'flat' && n > baseAmount) return 'Flat discount cannot exceed the item total.';
  return null;
}

/**
 * Compute the discount amount for a single line item.
 *
 * @param {'flat'|'percent'|null|undefined} type
 * @param {number} value
 * @param {number} lineTotal  quantity × unitPrice
 * @returns {number}  discount amount (≥ 0, capped at lineTotal)
 */
export function itemDiscountAmount(type, value, lineTotal) {
  if (!type || !value) return 0;
  const n = Number(value) || 0;
  if (type === 'flat') return Math.min(n, lineTotal);
  if (type === 'percent') return +(lineTotal * Math.min(n, 100) / 100).toFixed(2);
  return 0;
}

/**
 * Compute the order-level discount amount.
 *
 * @param {'flat'|'percent'|null|undefined} type
 * @param {number} value
 * @param {number} subtotalAfterItemDiscounts
 * @returns {number}
 */
export function orderDiscountAmount(type, value, subtotalAfterItemDiscounts) {
  return itemDiscountAmount(type, value, subtotalAfterItemDiscounts);
}

/**
 * Compute the full order totals with both item-level and order-level discounts.
 *
 * @param {Array<{quantity:number, unitPrice:number, discountType?:string, discountValue?:number}>} lines
 * @param {number} taxRate         Percentage (0–100)
 * @param {number} deliveryCharge  Flat fee
 * @param {string|null} orderDiscountType    'flat' | 'percent' | null
 * @param {number} orderDiscountValue
 * @returns {{ subtotal, itemDiscountTotal, discountedSubtotal, orderDiscountAmt, taxableSubtotal, taxAmount, deliveryCharge, total }}
 */
export function computeOrderTotals(lines, taxRate, deliveryCharge, orderDiscountType, orderDiscountValue) {
  let subtotal = 0;
  let itemDiscountTotal = 0;

  for (const l of lines) {
    const lineTotal = +(l.quantity * l.unitPrice).toFixed(2);
    subtotal += lineTotal;
    itemDiscountTotal += itemDiscountAmount(l.discountType, l.discountValue, lineTotal);
  }

  subtotal = +subtotal.toFixed(2);
  itemDiscountTotal = +itemDiscountTotal.toFixed(2);
  const discountedSubtotal = +(subtotal - itemDiscountTotal).toFixed(2);

  const orderDiscountAmt = +orderDiscountAmount(orderDiscountType, orderDiscountValue, discountedSubtotal).toFixed(2);
  const taxableSubtotal = +(discountedSubtotal - orderDiscountAmt).toFixed(2);
  const taxAmount = +(taxableSubtotal * ((taxRate ?? 0) / 100)).toFixed(2);
  const fee = +(deliveryCharge || 0).toFixed(2);
  const total = +(taxableSubtotal + taxAmount + fee).toFixed(2);

  return { subtotal, itemDiscountTotal, discountedSubtotal, orderDiscountAmt, taxableSubtotal, taxAmount, deliveryCharge: fee, total };
}
