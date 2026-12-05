'use strict';
/**
 * lang.js — Centralized UI string dictionary.
 * Supports two modes: 'en' (default simple English) and 'ur' (Roman Urdu).
 *
 * Usage:
 *   import { t } from '../shell/lang.js';
 *   t('new_order')       → "New Order"  or  "Naya Order"
 *
 * To add a new string: add both 'en' and 'ur' values below.
 */

export function t(key) {
  const entry = STRINGS[key];
  if (!entry) return key; // fallback: return raw key so nothing breaks
  return entry.en; // one fixed style: A1 English (the Roman Urdu hints are written next to labels)
}

/**
 * Page title / subtitle for a module from modules.js. Module ids use hyphens
 * ('new-order') but dictionary keys use underscores, so map between the two
 * (and fall back to the plain English title) instead of showing a raw key.
 */
const KEY_ALIASES = { 'whatsapp-deals': 'whatsapp' };
export function moduleText(mod, { subtitle = false } = {}) {
  const base = KEY_ALIASES[mod.id] || String(mod.id).replace(/-/g, '_');
  const key = subtitle ? `${base}_sub` : base;
  const hit = t(key);
  if (hit && hit !== key) return hit;
  return subtitle ? mod.subtitle : mod.title;
}

// ─── String Dictionary ────────────────────────────────────────────────────────
// en  = Simple easy English (default)
// ur  = Roman Urdu equivalent
const STRINGS = {

  // ── Navigation / Dock ──────────────────────────────────────────────────────
  new_order:          { en: 'New Order',           ur: 'Naya Order' },
  new_order_sub:      { en: 'Punch a new order',   ur: 'Order likhein' },
  menu_setup:         { en: 'Menu Setup',           ur: 'Menu' },
  menu_setup_sub:     { en: 'Manage items & pricing', ur: 'Items aur daam' },
  order_history:      { en: 'Order History',        ur: 'Purane Orders' },
  order_history_sub:  { en: 'Logs & reprints',      ur: 'Record aur reprint' },
  customers:          { en: 'Customers',             ur: 'Grahak' },
  customers_sub:      { en: 'Customer directory',   ur: 'Grahak ki list' },
  business:           { en: 'Cash & Sales',          ur: 'Cash & Sales' },
  business_sub:       { en: 'Sales, cash box & petty cash', ur: 'Sales, cash box & petty cash' },
  accounts:           { en: 'Accounts',              ur: 'Accounts' },
  accounts_sub:       { en: 'Cash, JazzCash, bank', ur: 'Cash, JazzCash, bank' },
  home:               { en: 'Home',                  ur: 'Ghar' },
  whatsapp:           { en: 'WhatsApp Deals',        ur: 'WhatsApp Deals' },
  whatsapp_sub:       { en: 'Bulk deal sender',      ur: 'Deals bhejein' },
  settings:           { en: 'Settings',              ur: 'Settings' },
  settings_sub:       { en: 'Configuration & Day Close', ur: 'Config aur din band' },

  // ── New Order / Cart ───────────────────────────────────────────────────────
  search_menu:        { en: 'Search menu…',          ur: 'Item dhundhein…' },
  tap_to_add:         { en: 'Tap an item to add it to the cart', ur: 'Koi item tap karein' },
  cart_empty:         { en: 'Cart is empty',         ur: 'Cart khali hai' },
  add_to_cart:        { en: 'Add to Cart',           ur: 'Cart mein Daalein' },
  complete_order:     { en: 'Complete Order',         ur: 'Order Mukammal Karein' },
  show_hide_cart:     { en: 'Show / Hide Cart',       ur: 'Cart Dikhaein / Chupaein' },

  // ── Order Types ────────────────────────────────────────────────────────────
  dine_in:            { en: 'Dine-In',               ur: 'Yahan Khana' },
  takeaway:           { en: 'Takeaway',               ur: 'Le Jana' },
  delivery:           { en: 'Delivery',               ur: 'Ghar Bhejo' },

  // ── Customer Fields ────────────────────────────────────────────────────────
  customer:           { en: 'Customer',               ur: 'Grahak' },
  customer_name:      { en: 'Customer name (optional)', ur: 'Naam (zarori nahi)' },
  customer_phone:     { en: 'Phone number',           ur: 'Phone number' },
  customer_address:   { en: 'Delivery address (required)', ur: 'Ghar ka pata (zarori)' },
  search_customer:    { en: 'Search by name or phone', ur: 'Naam ya number se dhundhein' },

  // ── Cart Totals ────────────────────────────────────────────────────────────
  subtotal:           { en: 'Subtotal',               ur: 'Jama' },
  item_discounts:     { en: 'Item Discounts',         ur: 'Item Chhoot' },
  order_discount:     { en: 'Order Discount',         ur: 'Order Chhoot' },
  tax:                { en: 'Tax',                    ur: 'Tax' },
  delivery_fee:       { en: 'Delivery Fee',           ur: 'Delivery Fee' },
  total:              { en: 'Total',                  ur: 'Kul Raqam' },
  item_discount:      { en: 'Item Discount',          ur: 'Chhoot' },

  // ── Payment ────────────────────────────────────────────────────────────────
  pay_with:           { en: 'Pay with',               ur: 'Payment:' },
  cash:               { en: 'Cash',                   ur: 'Cash' },
  bank:               { en: 'Bank',                   ur: 'Bank' },
  wallet:             { en: 'Wallet',                 ur: 'Wallet' },

  // ── Item Card ──────────────────────────────────────────────────────────────
  out_of_stock:       { en: 'Out of Stock',           ur: 'Stock Khatam' },
  no_items_category:  { en: 'No items in this category.', ur: 'Is category mein koi item nahi.' },
  no_items_search:    { en: 'No items match your search.', ur: 'Koi item nahi mila.' },

  // ── General Actions ────────────────────────────────────────────────────────
  save:               { en: 'Save',                   ur: 'Save Karein' },
  cancel:             { en: 'Cancel',                 ur: 'Wapas' },
  delete:             { en: 'Delete',                 ur: 'Mitaein' },
  edit:               { en: 'Edit',                   ur: 'Tabdeel Karein' },
  close:              { en: 'Close',                  ur: 'Band Karein' },
  print:              { en: 'Print',                  ur: 'Print' },
  add:                { en: 'Add',                    ur: 'Shaamil Karein' },
  remove:             { en: 'Remove',                 ur: 'Hataein' },
  search:             { en: 'Search',                 ur: 'Dhundhein' },
  confirm:            { en: 'Confirm',                ur: 'Theek Hai' },

  // ── Settings — Language Toggle ─────────────────────────────────────────────
  lang_english:       { en: 'English',                ur: 'English' },
  lang_roman_urdu:    { en: 'Roman Urdu (رومن اردو)', ur: 'Roman Urdu (رومن اردو)' },
  lang_label:         { en: 'Display Language',       ur: 'Zuban' },
  lang_hint:          { en: 'Changes labels across the whole app. Restart not needed.',
                        ur: 'Poory app ki zuban badal jaye gi.' },

  // ── Menu Setup ─────────────────────────────────────────────────────────────
  add_item:           { en: 'Add Item',               ur: 'Item Shaamil Karein' },
  item_name:          { en: 'Item name',              ur: 'Item ka naam' },
  category:           { en: 'Category',               ur: 'Qism' },
  price:              { en: 'Price',                  ur: 'Daam' },
  select_category:    { en: 'Select a category',      ur: 'Qism chunein' },
  add_category:       { en: 'Add Category',           ur: 'Nai Qism' },

  // ── Accounts ───────────────────────────────────────────────────────────────
  cash_in_hand:       { en: 'Cash in Hand',           ur: 'Haath mein Cash' },
  transfer:           { en: 'Transfer',               ur: 'Paise Bhejein' },
  opening_balance:    { en: 'Opening Balance',        ur: 'Shuruaati Raqam' },

  // ── Inventory ──────────────────────────────────────────────────────────────
  stock:              { en: 'Stock',                  ur: 'Maal' },
  purchase:           { en: 'Purchase',               ur: 'Khareedari' },
  supplier:           { en: 'Supplier',               ur: 'Dukandaar' },
  on_credit:          { en: 'On Credit',              ur: 'Udhaar par' },

  // ── Expenses ───────────────────────────────────────────────────────────────
  expense:            { en: 'Expense',                ur: 'Kharch' },
  payable:            { en: 'Credit Due',             ur: 'Udhaar Baaki' },
  pay_now:            { en: 'Pay Now',                ur: 'Abhi Dein' },
};
