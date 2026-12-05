'use strict';

import { posApi } from '../shell/posApi.js';
import { iconMarkup } from '../shell/icons.js';
import { attachRipple, attachRippleAll } from '../shell/ripple.js';
import { toaster } from '../shell/toast.js';
import { printAndNotify } from './shared/printReceipt.js';
import { openPaymentPopup } from './shared/paymentPopup.js';
import { hydrateItemImages } from './shared/imageCache.js';
import { searchBarHtml, wireSearchBar } from '../shell/searchBar.js';
import { validateDiscount, itemDiscountAmount, orderDiscountAmount } from '../shell/discount.js';
import { t } from '../shell/lang.js';
import { renderCategorySidebar } from '../shell/categorySidebar.js';
import { openNumpadPopup } from './shared/numpadPopup.js';
import { getPaymentAccountIconSvg } from './shared/paymentIcons.js';
import { getPrefs, setCartAccountDisplay } from '../shell/uiPrefs.js';
import { confirmAction } from '../shell/confirmDialog.js';
import { businessDateKey } from '../shell/businessDay.js';

const HELD_BILLS_KEY = 'pos.heldBills.v1';

function loadHeldBills() {
  try {
    const raw = localStorage.getItem(HELD_BILLS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveHeldBills(list) {
  try {
    localStorage.setItem(HELD_BILLS_KEY, JSON.stringify(list));
  } catch {
    // ignore quota
  }
}

const ORDER_TYPES = ['Dine-In', 'Takeaway', 'Delivery'];

/** Full value, always - never abbreviated to "1.2K". Whole-rupee
 *  amounts (the overwhelming majority here) print without decimals
 *  ("Rs. 12,500") so the number stays compact even when it's large;
 *  a genuine fractional amount still prints its cents in full so
 *  nothing is silently rounded away. */
function money(n) {
  const num = Number(n) || 0;
  const hasFraction = Math.round(num * 100) % 100 !== 0;
  const formatted = num.toLocaleString('en-PK', {
    minimumFractionDigits: hasFraction ? 2 : 0,
    maximumFractionDigits: 2,
  });
  return `Rs. ${formatted}`;
}

/** Re-orders the fresh category list to match a saved drag order (any new/unknown category is appended at the end). */
function applySavedCategoryOrder(freshCategories, savedOrderJson) {
  if (!savedOrderJson) return freshCategories;
  try {
    const saved = JSON.parse(savedOrderJson);
    if (!Array.isArray(saved)) return freshCategories;
    const known = new Set(freshCategories);
    const ordered = saved.filter((c) => known.has(c));
    const remaining = freshCategories.filter((c) => !ordered.includes(c));
    return [...ordered, ...remaining];
  } catch {
    return freshCategories;
  }
}

export function renderNewOrder() {
  const root = document.createElement('div');
  root.className = 'flex h-full w-full flex-col overflow-hidden bg-surface';
  root.innerHTML = `<div class="flex h-full w-full items-center justify-center text-sm text-ink-muted">Loading...</div>`;

  let cart = []; // [{ key, itemId, name, nameUrdu, unitPrice, quantity, imagePath }]
  let taxRate = 0;
  let deliveryCharge = 0;
  // Cashier override for THIS order's delivery fee - null means "use the
  // default from Settings > Restaurant & Receipt" (deliveryCharge above).
  // Set once the cashier edits the field in the cart, same idea as a
  // line's custom unitPrice overriding the menu price.
  let deliveryChargeOverride = null;
  let orderType = 'Dine-In';
  let lastOrderId = null;
  let activeCategory = 'All';
  let menuSearchTerm = '';
  let menuItems = [];
  let categories = [];
  let accounts = [];
  let selectedAccountId = null;
  // Discount state: order-level discount (item discounts live on each cart line)
  let orderDiscountType = null; // 'flat' | 'percent' | null
  let orderDiscountValue = 0;

  function computeTotals() {
    let subtotal = 0;
    let itemDiscountTotal = 0;
    for (const l of cart) {
      const lineTotal = +(l.quantity * l.unitPrice).toFixed(2);
      subtotal += lineTotal;
      itemDiscountTotal += itemDiscountAmount(l.discountType, l.discountValue, lineTotal);
    }
    subtotal = +subtotal.toFixed(2);
    itemDiscountTotal = +itemDiscountTotal.toFixed(2);
    const discountedSubtotal = +(subtotal - itemDiscountTotal).toFixed(2);
    const orderDiscAmt = +orderDiscountAmount(orderDiscountType, orderDiscountValue, discountedSubtotal).toFixed(2);
    const taxableSubtotal = +(discountedSubtotal - orderDiscAmt).toFixed(2);
    const taxAmount = +(taxableSubtotal * (taxRate / 100)).toFixed(2);
    const deliveryFee = orderType === 'Delivery' ? (deliveryChargeOverride ?? deliveryCharge) : 0;
    const total = +(taxableSubtotal + taxAmount + deliveryFee).toFixed(2);
    return { subtotal, itemDiscountTotal, discountedSubtotal, orderDiscAmt, taxAmount, deliveryFee, total };
  }

  function addToCart(item, variant = null, qty = 1) {
    const key = variant ? `${item.id}::${variant.label}` : String(item.id);
    const existing = cart.find((l) => l.key === key);
    if (existing) {
      existing.quantity += qty;
    } else {
      cart.push({
        key,
        itemId: item.id,
        name: variant ? `${item.name} (${variant.label})` : item.name,
        nameUrdu: item.name_urdu
          ? (variant ? `${item.name_urdu} (${variant.label})` : item.name_urdu)
          : null,
        unitPrice: variant ? variant.price : item.price,
        quantity: qty,
        imagePath: item.image_path || null,
      });
    }
    renderCart();
  }

  function setQuantity(key, quantity) {
    if (quantity <= 0) {
      cart = cart.filter((l) => l.key !== key);
    } else {
      const line = cart.find((l) => l.key === key);
      if (line) line.quantity = quantity;
    }
    renderCart();
  }

  function removeLine(key) {
    cart = cart.filter((l) => l.key !== key);
    renderCart();
  }

  function setCustomPrice(key, price) {
    const line = cart.find((l) => l.key === key);
    if (line && Number.isFinite(price) && price >= 0) line.unitPrice = price;
    renderCart();
  }

  function setDeliveryChargeOverride(amount) {
    deliveryChargeOverride = amount;
    renderCart();
  }

  function setLineDiscount(key, type, value) {
    const line = cart.find((l) => l.key === key);
    if (!line) return;
    const lineTotal = +(line.unitPrice * line.quantity).toFixed(2);
    const err = validateDiscount(type, value, lineTotal);
    if (err) {
      toaster.error(err);
      renderCart();
      return;
    }
    const num = Number(value) || 0;
    line.discountType = num > 0 ? type : null;
    line.discountValue = num > 0 ? num : 0;
    renderCart();
  }

  let dayStartTime = '00:00';

  async function clearCart(silent = false) {
    if (cart.length === 0) return;
    if (!silent) {
      const { total } = computeTotals();
      const count = cart.reduce((s, l) => s + (l.quantity || 0), 0);
      const ok = await confirmAction({
        title: 'Clear Cart?',
        message: `Remove all ${count} item(s) (${money(total)}) from the current order?`,
        confirmLabel: 'Clear Cart',
        tone: 'danger',
      });
      if (!ok) return;
    }
    cart = [];
    deliveryChargeOverride = null;
    orderDiscountType = null;
    orderDiscountValue = 0;
    renderCart();
    if (!silent) toaster.show('Cart cleared.', { duration: 1600 });
  }

  let heldBills = loadHeldBills();
  let activeHeldId = null;

  function syncHeldBadge() {
    const badge = root.querySelector('#held-count-badge');
    if (badge) {
      badge.textContent = String(heldBills.length);
      badge.classList.toggle('hidden', heldBills.length === 0);
    }
  }

  function buildLayout() {
    root.innerHTML = `
      <div class="flex h-full w-full overflow-hidden">
        <section class="flex h-full flex-1 flex-col overflow-hidden border-r border-border">
          <header class="flex items-center justify-between gap-3 border-b border-border px-5 py-3">
            <div>
              <h1 class="font-display text-xl font-bold text-ink">New Order</h1>
              <p class="text-sm text-ink-secondary">${t('tap_to_add')}</p>
            </div>
            <div class="flex items-center gap-2.5">
              <div class="w-56">${searchBarHtml({ placeholder: t('search_menu'), id: 'menu-order-search' })}</div>
              <div class="relative inline-flex">
                <button type="button" id="view-held-btn" title="Paused / Held Bills"
                  class="ripple-host flex h-10 items-center gap-1.5 rounded-xl border border-border bg-surface-raised px-3 text-xs font-bold text-ink-secondary transition-colors hover:border-accent hover:text-accent">
                  <span>⏸</span>
                  <span>Paused</span>
                </button>
                <span id="held-count-badge" class="pointer-events-none hidden absolute -right-1.5 -top-1.5 flex h-5 min-w-[20px] items-center justify-center rounded-full border border-border bg-accent px-1 font-nums text-[11px] font-bold text-accent-ink shadow-sm">0</span>
              </div>
              <div class="relative inline-flex">
                <button type="button" id="toggle-cart-btn" title="${t('show_hide_cart')}" aria-expanded="true"
                  class="ripple-host flex h-10 w-10 items-center justify-center rounded-xl border border-accent bg-accent text-accent-ink shadow-card transition-colors hover:bg-accent-hover">
                  <span class="h-5 w-5">${iconMarkup('cart')}</span>
                </button>
                <span id="cart-count-badge" class="pointer-events-none hidden absolute -right-1.5 -top-1.5 flex h-5 min-w-[20px] items-center justify-center rounded-full border border-border bg-surface-elevated px-1 font-nums text-[11px] font-bold text-ink shadow-sm">0</span>
              </div>
            </div>
          </header>
          <div class="flex flex-1 overflow-hidden">
            <nav id="category-sidebar" class="flex w-36 flex-shrink-0 flex-col gap-1 overflow-y-auto border-r border-border bg-surface-raised p-2"></nav>
            <div id="menu-grid" class="flex-1 overflow-y-auto px-5 py-4"></div>
          </div>
        </section>

        <aside id="order-cart-aside" style="width: var(--cart-width, 400px);" class="flex h-full flex-shrink-0 flex-col overflow-hidden bg-surface-raised transition-[width] duration-150 ease-out">
          <div class="border-b border-border p-5">
            <div id="order-type-buttons" class="grid grid-cols-3 gap-2"></div>
            <div id="payment-account-buttons" class="mt-2.5 flex flex-wrap gap-1.5"></div>
            <div id="customer-fields" class="mt-4 flex flex-col gap-2.5"></div>
          </div>

          <div id="cart-lines" class="flex-1 overflow-y-auto p-5"></div>

          <div class="border-t border-border bg-surface p-5">
            <div id="cart-totals" class="mb-3 flex flex-col gap-2 text-base"></div>
            <div class="flex gap-2">
              <button type="button" id="clear-cart-btn" title="Clear entire cart (F4)"
                class="ripple-host flex items-center justify-center rounded-xl border border-border bg-surface-raised px-3 py-3.5 text-ink-muted transition-colors hover:border-red-500 hover:text-red-400 disabled:cursor-not-allowed disabled:opacity-40">
                <span class="block h-4 w-4">${iconMarkup('trash')}</span>
              </button>
              <button type="button" id="hold-bill-btn" title="Pause / Hold bill for seated customer (F8)"
                class="ripple-host rounded-xl border border-border bg-surface-raised px-3.5 py-3.5 text-sm font-bold text-ink-secondary transition-colors hover:border-accent hover:text-accent disabled:cursor-not-allowed disabled:opacity-40">
                ⏸ Pause
              </button>
              <button type="button" id="submit-order-btn" title="Complete Order (F9 or Ctrl+Enter)"
                class="ripple-host flex-1 rounded-xl bg-accent px-4 py-3.5 text-base font-bold text-accent-ink shadow-card transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:bg-border-strong disabled:text-ink-muted">
                ${t('complete_order')}
              </button>
            </div>
          </div>
        </aside>
      </div>
    `;

    setupGridAutoScroll(root.querySelector('#menu-grid'));
    renderOrderTypeButtons();
    renderAccountButtons();
    renderCustomerFields();
    renderMenu();
    renderCart();

    wireSearchBar(root, (value) => {
      menuSearchTerm = value;
      renderMenuGrid();
    });

    let cartOpen = true;
    const toggleCartBtn = root.querySelector('#toggle-cart-btn');
    const cartAside = root.querySelector('#order-cart-aside');
    attachRipple(toggleCartBtn);
    toggleCartBtn?.addEventListener('click', () => {
      cartOpen = !cartOpen;
      cartAside.style.width = cartOpen ? 'var(--cart-width, 400px)' : '0px';
      toggleCartBtn.setAttribute('aria-expanded', String(cartOpen));
      toggleCartBtn.classList.toggle('bg-accent', cartOpen);
      toggleCartBtn.classList.toggle('text-accent-ink', cartOpen);
      toggleCartBtn.classList.toggle('border-accent', cartOpen);
      toggleCartBtn.classList.toggle('bg-surface-raised', !cartOpen);
      toggleCartBtn.classList.toggle('text-ink-secondary', !cartOpen);
      toggleCartBtn.classList.toggle('border-border', !cartOpen);
    });

    root.querySelector('#submit-order-btn').addEventListener('click', submitOrder);
    attachRipple(root.querySelector('#submit-order-btn'));
    root.querySelector('#clear-cart-btn')?.addEventListener('click', clearCart);
    root.querySelector('#hold-bill-btn')?.addEventListener('click', openPauseBillModal);
    root.querySelector('#view-held-btn')?.addEventListener('click', openPausedBillsManager);
    syncHeldBadge();
  }

  function renderAccountButtons() {
    const container = root.querySelector('#payment-account-buttons');
    if (!container) return;
    const saleAccounts = accounts.filter((a) => !a.is_petty);
    if (saleAccounts.length === 0) {
      container.innerHTML = '';
      return;
    }
    const mode = getPrefs().cartAccountDisplay || 'both';
    const acctStyle = (type, selected) => {
      if (type === 'bank') {
        return selected
          ? 'border-blue-600 bg-blue-600 text-white shadow-card'
          : 'border-blue-500/40 bg-blue-500/10 text-ink hover:border-blue-500 hover:bg-blue-500/20';
      }
      if (type === 'wallet') {
        return selected
          ? 'border-emerald-600 bg-emerald-600 text-white shadow-card'
          : 'border-emerald-500/40 bg-emerald-500/10 text-ink hover:border-emerald-500 hover:bg-emerald-500/20';
      }
      return selected
        ? 'border-accent bg-accent text-accent-ink shadow-card'
        : 'border-amber-500/40 bg-amber-500/10 text-ink hover:border-accent hover:bg-accent/15';
    };

    const nextMode = mode === 'both' ? 'icon' : mode === 'icon' ? 'name' : 'both';
    const modeLabel = mode === 'both' ? 'Icon+Name' : mode === 'icon' ? 'Icon' : 'Name';

    container.innerHTML = `
      <div class="flex w-full flex-wrap items-center gap-1.5">
        ${saleAccounts
          .map((a) => {
            const selected = Number(a.id) === Number(selectedAccountId);
            const showIcon = mode === 'both' || mode === 'icon';
            const showName = mode === 'both' || mode === 'name';
            return `
          <button type="button" data-acct-id="${a.id}" title="${a.name}"
            class="acct-btn ripple-host flex items-center gap-1.5 rounded-xl border px-2.5 py-2 text-xs font-bold transition-all ${acctStyle(a.type, selected)}">
            ${showIcon ? getPaymentAccountIconSvg(a, 'h-5 w-5') : ''}
            ${showName ? `<span>${a.name}</span>` : ''}
          </button>`;
          })
          .join('')}
        <button type="button" id="acct-display-toggle" title="Switch: Icon + Name / Icon Only / Name Only"
          class="ml-auto rounded-lg border border-border bg-surface px-2 py-1 text-[10px] font-semibold text-ink-muted hover:border-accent hover:text-accent">
          ${modeLabel}
        </button>
      </div>`;
    container.querySelectorAll('.acct-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedAccountId = Number(btn.dataset.acctId) || null;
        renderAccountButtons();
      });
    });
    container.querySelector('#acct-display-toggle')?.addEventListener('click', () => {
      setCartAccountDisplay(nextMode);
      renderAccountButtons();
    });
    attachRippleAll(container, '.acct-btn');
  }

  function renderOrderTypeButtons() {
    const container = root.querySelector('#order-type-buttons');
    container.innerHTML = ORDER_TYPES.map(
      (type) => `
      <button type="button" data-type="${type}"
        class="type-btn ripple-host rounded-xl border px-2 py-3 text-sm font-medium transition-colors
               ${type === orderType ? 'border-accent bg-accent/10 text-accent' : 'border-border text-ink-secondary hover:border-accent/30'}">
        ${type}
      </button>`
    ).join('');
    container.querySelectorAll('.type-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        orderType = btn.dataset.type;
        renderOrderTypeButtons();
        renderCustomerFields();
        renderCart(); // delivery charge line only shows for Delivery, so totals must recompute here too
      });
    });
    attachRippleAll(container, '.type-btn');
  }

  let customerMatchDebounce = null;
  let importedCustomerId = null; // set once an import/exact-match has been applied, so we stop nagging

  /** Mirrors electron/utils/phone.js - used here only to tell whether
   *  a typed number is genuinely a different customer before offering
   *  to import it (so "0300 1234567" vs "03001234567" don't count as
   *  two different matches). */
  function normalizePhone(raw) {
    if (!raw) return '';
    let digits = String(raw).replace(/\D+/g, '');
    if (!digits) return '';
    digits = digits.replace(/^0092/, '').replace(/^92/, '').replace(/^0/, '');
    return digits ? `92${digits}` : '';
  }

  function renderCustomerFields(preserveValues = true) {
    const container = root.querySelector('#customer-fields');
    const prevName = preserveValues ? (container.querySelector('[name="customerName"]')?.value ?? '') : '';
    const prevPhone = preserveValues ? (container.querySelector('[name="customerPhone"]')?.value ?? '') : '';
    const prevAddress = preserveValues ? (container.querySelector('[name="customerAddress"]')?.value ?? '') : '';
    if (!preserveValues) importedCustomerId = null;

    container.innerHTML = `
      <div class="flex items-center justify-between">
        <span class="text-xs font-medium text-ink-secondary">${t('customer')}</span>
        <button type="button" id="customer-search-toggle" title="Find existing customer"
          class="ripple-host flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg text-ink-muted hover:bg-surface hover:text-accent">
          <span class="h-4 w-4">${iconMarkup('search')}</span>
        </button>
      </div>
      <div id="customer-search-wrap" class="search-collapse">
        <div class="flex flex-col gap-1.5 pb-2.5">
          <input type="text" id="customer-search-input" autocomplete="off" placeholder="${t('search_customer')}"
            class="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20" />
          <div id="customer-search-results" class="hidden flex-col gap-1 overflow-y-auto rounded-lg border border-border bg-surface p-1.5 shadow-card" style="max-height: 208px;"></div>
        </div>
      </div>
      <input name="customerName" autocomplete="off" placeholder="${t('customer_name')}" value="${prevName}"
        class="rounded-lg border border-border bg-surface px-3 py-2 text-sm focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20" />
      <input name="customerPhone" autocomplete="off" placeholder="Phone number (optional)" value="${prevPhone}"
        class="rounded-lg border border-border bg-surface px-3 py-2 text-sm focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20" />
      <div id="customer-match" class="hidden flex-col gap-1.5"></div>
      ${
        orderType === 'Delivery'
          ? `<textarea name="customerAddress" placeholder="${t('customer_address')}" rows="2"
               class="rounded-lg border border-border bg-surface px-3 py-2 text-sm focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20">${prevAddress}</textarea>`
          : ''
      }
    `;

    const nameInput = container.querySelector('[name="customerName"]');
    const phoneInput = container.querySelector('[name="customerPhone"]');
    const matchEl = container.querySelector('#customer-match');
    const searchToggle = container.querySelector('#customer-search-toggle');
    const searchWrap = container.querySelector('#customer-search-wrap');
    const searchInput = container.querySelector('#customer-search-input');
    const searchResults = container.querySelector('#customer-search-results');
    attachRipple(searchToggle);

    function closeCustomerSearch() {
      searchWrap.classList.remove('is-open');
      searchInput.value = '';
      searchResults.classList.add('hidden');
      searchResults.classList.remove('flex');
      searchResults.innerHTML = '';
    }

    searchToggle.addEventListener('click', () => {
      const opening = !searchWrap.classList.contains('is-open');
      searchWrap.classList.toggle('is-open', opening);
      if (opening) {
        // Wait for the expand transition to actually finish before
        // focusing - focusing mid-transition on a still-growing
        // container can yank the page scroll position around.
        setTimeout(() => searchInput.focus(), 220);
      } else {
        closeCustomerSearch();
      }
    });

    // Debounced, server-side search (never fetches the whole customer
    // table into the renderer) - stays fast whether there are 20
    // customers on file or 5,000, and a stale response that lands
    // after a newer one is dropped so fast typing never flashes an
    // out-of-date result list.
    let searchDebounce = null;
    let searchRequestId = 0;
    searchInput.addEventListener('input', () => {
      const term = searchInput.value.trim();
      clearTimeout(searchDebounce);
      if (!term) {
        searchResults.classList.add('hidden');
        searchResults.classList.remove('flex');
        searchResults.innerHTML = '';
        return;
      }
      searchDebounce = setTimeout(async () => {
        const requestId = ++searchRequestId;
        try {
          // `lite` skips the order-aggregate join and address lookups
          // this dropdown never displays - keeps each keystroke cheap
          // no matter how big the customer table gets.
          const { rows } = await posApi.customers.list({ search: term, limit: 8, lite: true });
          if (requestId !== searchRequestId) return; // a newer keystroke's search already superseded this one
          if (rows.length === 0) {
            searchResults.classList.remove('hidden');
            searchResults.classList.add('flex');
            searchResults.innerHTML = `<p class="px-2 py-2 text-xs text-ink-muted">No matching customers.</p>`;
            return;
          }
          searchResults.classList.remove('hidden');
          searchResults.classList.add('flex');
          searchResults.innerHTML = rows
            .map(
              (c) => `
              <button type="button" data-customer-id="${c.id}"
                class="customer-result-btn ripple-host flex w-full flex-shrink-0 flex-col items-start rounded-lg px-2.5 py-1.5 text-left text-xs hover:bg-accent/10">
                <span class="w-full truncate font-medium leading-5 text-ink">${c.name}</span>
                <span class="w-full truncate leading-5 text-ink-muted">${c.phone}</span>
              </button>`
            )
            .join('');
          searchResults.querySelectorAll('.customer-result-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
              const customer = rows.find((c) => c.id === Number(btn.dataset.customerId));
              if (customer) {
                applyImport(customer);
                closeCustomerSearch();
              }
            });
          });
          attachRippleAll(searchResults, '.customer-result-btn');
        } catch (err) {
          console.error('[new-order] customer search failed (non-blocking)', err);
        }
      }, 250);
    });

    function applyImport(customer) {
      nameInput.value = customer.name;
      phoneInput.value = customer.phone;
      const addressInput = container.querySelector('[name="customerAddress"]');
      if (addressInput) {
        const defaultAddr = (customer.addresses || []).find((a) => a.is_default) || (customer.addresses || [])[0];
        if (defaultAddr) addressInput.value = defaultAddr.address;
      }
      importedCustomerId = customer.id;
      matchEl.classList.add('hidden');
      matchEl.innerHTML = '';
      toaster.show(`Imported "${customer.name}" from your customer records.`, { duration: 1800 });
    }

    // Import suggestions are driven ENTIRELY by the phone number field -
    // typing a name never triggers this (a name match is too weak a
    // signal and was popping up the "Import" button for unrelated
    // customers who just share a common name). It only fires once a
    // full number has actually been typed, not on every keystroke.
    async function checkForMatches() {
      const phoneVal = phoneInput.value.trim();
      const phoneDigits = phoneVal.replace(/\D+/g, '');

      if (importedCustomerId && phoneVal === (matchEl.dataset.lastPhone || '')) {
        return; // already imported this exact record - no need to suggest it back
      }
      if (phoneDigits.length < 10) {
        matchEl.classList.add('hidden');
        matchEl.innerHTML = '';
        return;
      }

      try {
        const { rows } = await posApi.customers.list({ search: phoneVal, limit: 3 });
        const typedNormalized = normalizePhone(phoneVal);
        const matches = rows.filter((c) => c.id !== importedCustomerId && normalizePhone(c.phone) !== typedNormalized);

        if (matches.length === 0) {
          matchEl.classList.add('hidden');
          matchEl.innerHTML = '';
          return;
        }

        matchEl.classList.remove('hidden');
        matchEl.classList.add('flex');
        matchEl.innerHTML = matches
          .map(
            (c) => `
            <button type="button" data-import-id="${c.id}"
              class="import-btn ripple-host flex items-center justify-between gap-2 rounded-lg border border-accent/30 bg-accent/5 px-3 py-1.5 text-left text-xs text-accent transition-colors hover:bg-accent/10">
              <span class="truncate">Import <span class="font-medium">${c.name}</span> &middot; ${c.phone}</span>
              <span class="flex-shrink-0 font-medium">Use</span>
            </button>`
          )
          .join('');
        matchEl.querySelectorAll('.import-btn').forEach((btn) => {
          btn.addEventListener('click', () => {
            const customer = matches.find((c) => c.id === Number(btn.dataset.importId));
            if (customer) {
              matchEl.dataset.lastPhone = customer.phone;
              applyImport(customer);
            }
          });
        });
        attachRippleAll(matchEl, '.import-btn');
      } catch (err) {
        console.error('[new-order] customer match lookup failed (non-blocking)', err);
      }
    }

    nameInput.addEventListener('input', () => {
      importedCustomerId = null;
    });
    phoneInput.addEventListener('input', () => {
      importedCustomerId = null;
      clearTimeout(customerMatchDebounce);
      customerMatchDebounce = setTimeout(checkForMatches, 300);
    });
  }

  /** Persists the current `categories` order so tab drag-reorders survive a refresh. */
  async function saveCategoryOrder() {
    try {
      await posApi.settings.set({ menu_category_order: JSON.stringify(categories) });
    } catch (err) {
      console.error('[new-order] failed to save category order (non-blocking)', err);
    }
  }

  function renderMenuTabs() {
    const sidebarEl = root.querySelector('#category-sidebar');
    if (!sidebarEl) return;
    const countByCat = new Map();
    for (const item of menuItems) {
      countByCat.set(item.category, (countByCat.get(item.category) || 0) + 1);
    }
    const items = [
      { key: 'All', label: 'All Items', count: menuItems.length, draggable: false },
      ...categories.map((cat) => ({
        key: cat,
        label: cat,
        count: countByCat.get(cat) || 0,
        draggable: true,
      })),
    ];
    renderCategorySidebar(sidebarEl, {
      title: 'Categories',
      headerIcon: 'utensils',
      items,
      activeKey: activeCategory,
      onSelect: (key) => {
        activeCategory = key;
        renderMenuTabs();
        renderMenuGrid();
      },
      onReorder: (fromKey, toKey) => {
        const from = categories.indexOf(fromKey);
        const to = categories.indexOf(toKey);
        if (from === -1 || to === -1) return;
        categories.splice(from, 1);
        categories.splice(to, 0, fromKey);
        renderMenuTabs();
        saveCategoryOrder();
      },
    });
  }

  function menuCardThumb(item) {
    if (!item.image_path) {
      return `<span style="height: var(--item-thumb-h, 148px);" class="flex w-full items-center justify-center rounded-lg bg-surface-raised text-ink-muted transition-[height] duration-150 ease-out">
                <span class="h-8 w-8">${iconMarkup('utensils')}</span>
              </span>`;
    }
    return `<img data-image-path="${item.image_path}" alt="" style="height: var(--item-thumb-h, 148px);" class="w-full rounded-lg object-cover opacity-0 transition-[opacity,height] duration-200 bg-surface-raised" />`;
  }

  function menuCardPriceLine(item) {
    const variants = item.priceVariants || [];
    if (variants.length === 0) return `<p class="font-nums text-base font-extrabold text-accent">${money(item.price)}</p>`;
    const min = Math.min(...variants.map((v) => v.price));
    return `<p class="font-nums text-base font-bold text-accent">From ${money(min)}</p>`;
  }

  /**
   * Auto-scrolls the menu grid while a card is being dragged near the
   * top or bottom edge, so an item can be dragged all the way up (or
   * down) past whatever is currently in view instead of getting stuck
   * at the visible edge of the scroll area.
   */
  function setupGridAutoScroll(gridEl) {
    const EDGE = 70; // px from top/bottom that starts scrolling
    const MAX_SPEED = 18; // px per dragover tick at the very edge
    gridEl.addEventListener('dragover', (e) => {
      const rect = gridEl.getBoundingClientRect();
      const distFromTop = e.clientY - rect.top;
      const distFromBottom = rect.bottom - e.clientY;
      if (distFromTop < EDGE) {
        gridEl.scrollTop -= MAX_SPEED * (1 - Math.max(distFromTop, 0) / EDGE);
      } else if (distFromBottom < EDGE) {
        gridEl.scrollTop += MAX_SPEED * (1 - Math.max(distFromBottom, 0) / EDGE);
      }
    });
  }

  /** Persists the current global `menuItems` order after a drag-reorder in the grid. */
  async function saveItemOrder() {
    try {
      await posApi.items.reorder(menuItems.map((i) => i.id));
    } catch (err) {
      console.error('[new-order] failed to save item order (non-blocking)', err);
    }
  }

  /**
   * Read-only-ish detail popup opened by tapping anywhere on a menu
   * card (except the "+" button). Blurred backdrop, full description,
   * and its own quantity + Add to Cart controls so a click-through
   * customer never accidentally adds an item just by viewing it.
   */
  function openItemDetail(item) {
    let selectedVariant = item.priceVariants?.length ? item.priceVariants[0] : null;
    let qty = 1;
    const hasDescription = !!(item.description && item.description.trim());

    const overlay = document.createElement('div');
    // overflow-y-auto on the overlay itself (not just the card's inner
    // content) is what makes this work on short screens: if the card
    // ever ends up taller than the viewport - a small landscape
    // tablet, a resized desktop window, a phone - the whole overlay
    // scrolls instead of clipping the top/bottom with no way to reach
    // it. items-center still centers the card whenever it DOES fit.
    overlay.className = 'fixed inset-0 z-40 flex items-center justify-center overflow-y-auto p-3 sm:p-4';
    overlay.innerHTML = `
      <div class="item-detail-scrim scrim-enter absolute inset-0 bg-black/60 backdrop-blur-md"></div>
      <div class="modal-pop relative my-auto flex max-h-[calc(100vh-1.5rem)] w-full max-w-sm flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-modal sm:max-h-[calc(100vh-2rem)]">
        <div class="relative flex-shrink-0 overflow-hidden rounded-t-2xl">
          ${
            item.image_path
              ? `<img data-image-path="${item.image_path}" alt="" class="h-36 w-full object-cover opacity-0 transition-opacity duration-200 bg-surface-raised sm:h-44" />`
              : `<div class="flex h-36 w-full items-center justify-center bg-surface-raised text-ink-muted sm:h-44"><span class="h-8 w-8">${iconMarkup('utensils')}</span></div>`
          }
        </div>
        <button type="button" id="item-detail-close" title="Close"
          style="position: absolute; top: 1rem; right: 1rem; z-index: 10;"
          class="ripple-host flex h-9 w-9 items-center justify-center rounded-full bg-ink/70 text-white shadow-modal ring-2 ring-white/80 backdrop-blur-sm hover:bg-ink/90">
          <span class="h-4 w-4">${iconMarkup('close')}</span>
        </button>

        <div class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4 sm:p-5">
          <div>
            <p class="text-[11px] uppercase tracking-wide text-ink-muted">${item.category}</p>
            <h3 class="font-display text-lg font-bold text-ink">${item.name}</h3>
            ${!item.is_available ? '<p class="mt-0.5 text-xs font-medium text-ink-muted">Currently out of stock</p>' : ''}
          </div>

          <p class="text-sm leading-relaxed text-ink-secondary">
            ${hasDescription ? item.description : '<span class="text-ink-muted">No description added for this item.</span>'}
          </p>

          ${
            item.priceVariants?.length
              ? `<div class="flex flex-col gap-2">
                  <span class="text-xs font-medium text-ink-secondary">Choose a price option</span>
                  <div id="item-detail-variants" class="flex flex-col gap-2">
                    ${item.priceVariants
                      .map(
                        (v, i) => `
                      <button type="button" data-variant-label="${v.label}"
                        class="detail-variant-option ripple-host flex items-center justify-between rounded-xl border px-3.5 py-2.5 text-sm transition-colors
                               ${i === 0 ? 'border-accent bg-accent/10 text-accent' : 'border-border text-ink hover:border-accent/40 hover:bg-accent/5'}">
                        <span>${v.label}</span>
                        <span class="font-nums font-medium">${money(v.price)}</span>
                      </button>`
                      )
                      .join('')}
                  </div>
                </div>`
              : `<p class="font-nums text-xl font-bold text-accent">${money(item.price)}</p>`
          }

          <div class="flex items-center justify-between rounded-xl border border-border p-2">
            <span class="pl-1 text-sm font-medium text-ink-secondary">Quantity</span>
            <div class="flex items-center gap-2">
              <button type="button" id="item-detail-qty-minus"
                class="ripple-host flex h-8 w-8 items-center justify-center rounded-lg border border-border text-ink-secondary hover:border-accent/40 hover:text-accent">-</button>
              <input id="item-detail-qty" type="number" min="1" step="1" value="1"
                title="Click to type a custom quantity"
                class="w-12 rounded-lg border border-transparent bg-transparent text-center font-nums text-sm text-ink hover:border-border focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent/20" />
              <button type="button" id="item-detail-qty-plus"
                class="ripple-host flex h-8 w-8 items-center justify-center rounded-lg border border-border text-ink-secondary hover:border-accent/40 hover:text-accent">+</button>
            </div>
          </div>

          <button type="button" id="item-detail-add" ${item.is_available ? '' : 'disabled'}
            class="ripple-host w-full rounded-xl bg-accent px-4 py-3 text-sm font-semibold text-white shadow-card transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:bg-border-strong disabled:text-ink-muted">
            ${t('add_to_cart')}
          </button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);
    hydrateItemImages(overlay);

    function close() {
      overlay.remove();
    }
    overlay.querySelector('.item-detail-scrim').addEventListener('click', close);
    overlay.querySelector('#item-detail-close').addEventListener('click', close);
    attachRipple(overlay.querySelector('#item-detail-close'));

    const qtyInput = overlay.querySelector('#item-detail-qty');
    function setQty(n) {
      qty = Math.max(1, Math.floor(n) || 1);
      qtyInput.value = qty;
    }
    overlay.querySelector('#item-detail-qty-minus').addEventListener('click', () => setQty(qty - 1));
    overlay.querySelector('#item-detail-qty-plus').addEventListener('click', () => setQty(qty + 1));
    qtyInput.addEventListener('change', () => setQty(Number(qtyInput.value)));
    qtyInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') qtyInput.blur();
    });

    if (item.priceVariants?.length) {
      overlay.querySelectorAll('.detail-variant-option').forEach((btn) => {
        btn.addEventListener('click', () => {
          selectedVariant = item.priceVariants.find((v) => v.label === btn.dataset.variantLabel);
          overlay.querySelectorAll('.detail-variant-option').forEach((b) => {
            const isSelected = b === btn;
            b.classList.toggle('border-accent', isSelected);
            b.classList.toggle('bg-accent/10', isSelected);
            b.classList.toggle('text-accent', isSelected);
            b.classList.toggle('border-border', !isSelected);
            b.classList.toggle('text-ink', !isSelected);
          });
        });
      });
      attachRippleAll(overlay, '.detail-variant-option');
    }

    overlay.querySelector('#item-detail-add')?.addEventListener('click', () => {
      addToCart(item, selectedVariant, qty);
      close();
    });
    attachRippleAll(overlay, '.ripple-host');
  }

  function renderMenuGrid() {
    const gridEl = root.querySelector('#menu-grid');
    let visible = activeCategory === 'All' ? menuItems : menuItems.filter((i) => i.category === activeCategory);
    if (menuSearchTerm) {
      const q = menuSearchTerm.toLowerCase();
      visible = visible.filter((i) => i.name.toLowerCase().includes(q));
    }

    if (visible.length === 0) {
      gridEl.innerHTML = `<p class="px-2 py-10 text-center text-sm text-ink-muted">${menuItems.length === 0 ? t('no_items_category') : t('no_items_search')}</p>`;
      return;
    }

    gridEl.innerHTML = `
      <div class="grid gap-3.5" style="grid-template-columns: repeat(auto-fill, minmax(var(--item-card-min, 230px), 1fr));">
        ${visible
          .map(
            (item) => `
          <div data-card-id="${item.id}" draggable="true"
            style="padding: calc(12px * var(--item-card-scale, 1)); gap: calc(10px * var(--item-card-scale, 1));"
            class="menu-card group flex cursor-pointer flex-col rounded-xl border border-border bg-surface shadow-card transition-all
                   ${item.is_available ? 'hover:-translate-y-0.5 hover:border-accent/60 hover:shadow-card-hover' : 'opacity-45'}">
            ${menuCardThumb(item)}
            <div class="flex items-end justify-between gap-2 pt-0.5">
              <div class="min-w-0 flex-1">
                <p class="truncate font-bold leading-snug text-ink" style="font-size: calc(15.5px * var(--item-card-scale, 1));" title="${item.name}">${item.name}</p>
                <div style="font-size: calc(15px * var(--item-card-scale, 1));">${menuCardPriceLine(item)}</div>
                ${!item.is_available ? '<p class="text-[11px] text-ink-muted">Out of stock</p>' : ''}
              </div>
              <button type="button" data-add-id="${item.id}" ${item.is_available ? '' : 'disabled'} title="Add to cart"
                style="width: calc(36px * var(--item-card-scale, 1)); height: calc(36px * var(--item-card-scale, 1)); font-size: calc(19px * var(--item-card-scale, 1));"
                class="add-btn ripple-host flex flex-shrink-0 items-center justify-center rounded-lg bg-accent font-bold leading-none text-accent-ink shadow-card transition-transform hover:scale-105 hover:bg-accent-hover active:scale-95 disabled:cursor-not-allowed disabled:bg-border-strong disabled:text-ink-muted">
                +
              </button>
            </div>
          </div>`
          )
          .join('')}
      </div>
    `;

    hydrateItemImages(gridEl);

    // The "+" button is the ONLY way to add to the cart. For a
    // single-price item it adds straight away. For a multi-price item
    // it opens the SAME detail popup the card itself opens (photo +
    // description + price options + qty) instead of a bare price list,
    // so the "+" and "click the card" paths always look identical for
    // multi-price items - only single-price items skip the popup.
    gridEl.querySelectorAll('.add-btn:not(:disabled)').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const item = menuItems.find((i) => i.id === Number(btn.dataset.addId));
        if (!item) return;
        if (item.priceVariants?.length) openItemDetail(item);
        else addToCart(item);
      });
    });

    // Clicking anywhere else on the card opens the read-only detail
    // popup (photo + description) with a blurred backdrop - it never
    // adds to the cart by itself.
    gridEl.querySelectorAll('.menu-card').forEach((card) => {
      const item = menuItems.find((i) => i.id === Number(card.dataset.cardId));
      if (!item) return;
      card.addEventListener('click', (e) => {
        if (e.target.closest('.add-btn')) return;
        openItemDetail(item);
      });
    });
    attachRippleAll(gridEl, '.add-btn:not(:disabled)');

    // Drag a card left/right/up/down to reorder the whole menu. The
    // dragged item is re-spliced into the FULL menuItems array (not
    // just the filtered/visible list) so category filters and search
    // never scramble the order of items outside the current view.
    let draggedId = null;
    gridEl.querySelectorAll('.menu-card').forEach((card) => {
      card.addEventListener('dragstart', (e) => {
        draggedId = Number(card.dataset.cardId);
        e.dataTransfer.effectAllowed = 'move';
        card.classList.add('opacity-40');
      });
      card.addEventListener('dragend', () => card.classList.remove('opacity-40'));
      card.addEventListener('dragover', (e) => {
        e.preventDefault();
        card.classList.add('ring-2', 'ring-accent/50');
      });
      card.addEventListener('dragleave', () => card.classList.remove('ring-2', 'ring-accent/50'));
      card.addEventListener('drop', (e) => {
        e.preventDefault();
        card.classList.remove('ring-2', 'ring-accent/50');
        const targetId = Number(card.dataset.cardId);
        if (!draggedId || draggedId === targetId) return;
        const fromIdx = menuItems.findIndex((i) => i.id === draggedId);
        const toIdx = menuItems.findIndex((i) => i.id === targetId);
        if (fromIdx === -1 || toIdx === -1) return;
        const [moved] = menuItems.splice(fromIdx, 1);
        menuItems.splice(menuItems.findIndex((i) => i.id === targetId) + (fromIdx < toIdx ? 1 : 0), 0, moved);
        renderMenuGrid();
        saveItemOrder();
      });
    });
  }

  function renderMenu() {
    renderMenuTabs();
    renderMenuGrid();
  }

  function cartThumb(line) {
    if (!line.imagePath) {
      return `<span class="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg bg-surface text-ink-muted">
                <span class="h-4 w-4">${iconMarkup('utensils')}</span>
              </span>`;
    }
    return `<img data-image-path="${line.imagePath}" alt="" class="h-10 w-10 flex-shrink-0 rounded-lg object-cover opacity-0 transition-opacity duration-200 bg-surface" />`;
  }

  function renderCart() {
    const linesEl = root.querySelector('#cart-lines');
    const totalsEl = root.querySelector('#cart-totals');
    const submitBtn = root.querySelector('#submit-order-btn');
    const badgeEl = root.querySelector('#cart-count-badge');
    if (badgeEl) {
      const totalQty = cart.reduce((s, l) => s + (l.quantity || 0), 0);
      badgeEl.textContent = String(totalQty);
      badgeEl.classList.toggle('hidden', totalQty === 0);
    }

    if (cart.length === 0) {
      linesEl.innerHTML = `
        <div class="flex h-full flex-col items-center justify-center gap-2 text-center">
          <span class="h-8 w-8 text-ink-muted">${iconMarkup('receipt')}</span>
          <p class="text-sm text-ink-muted">${t('cart_empty')}</p>
        </div>`;
    } else {
      linesEl.innerHTML = cart
        .map((line) => {
          const lineGross = +(line.unitPrice * line.quantity).toFixed(2);
          const discType = line.discountType || 'flat';
          const discVal = line.discountValue || 0;
          const discAmt = itemDiscountAmount(line.discountType, discVal, lineGross);
          const lineNet = +(lineGross - discAmt).toFixed(2);
          return `
        <div class="cart-line-enter mb-2.5 flex flex-col gap-2 rounded-xl border border-border bg-surface p-3">
          <div class="flex items-center justify-between gap-2">
            <div class="flex min-w-0 flex-1 items-center gap-2.5">
              ${cartThumb(line)}
              <div class="min-w-0 flex-1">
                <p class="truncate text-sm font-bold text-ink" title="${line.name}">${line.name}</p>
                <button type="button" data-price-popup="${line.key}" title="Click to change unit price"
                  class="font-nums text-xs text-ink-secondary hover:text-accent">
                  ${money(line.unitPrice)} each ✎
                </button>
              </div>
            </div>
            <button type="button" data-remove-key="${line.key}" title="Remove from cart"
              class="ripple-host flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg text-ink-muted hover:bg-red-500/15 hover:text-red-400">
              <span class="h-3.5 w-3.5">${iconMarkup('close')}</span>
            </button>
          </div>
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-1">
              <button type="button" data-qty-minus="${line.key}" class="ripple-host flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-surface-raised font-bold text-ink-secondary hover:border-accent hover:text-accent">-</button>
              <button type="button" data-qty-popup="${line.key}" title="Click to enter quantity"
                class="ripple-host flex h-8 min-w-[40px] items-center justify-center rounded-lg border border-border bg-surface-raised px-2 font-nums text-sm font-bold text-ink hover:border-accent hover:text-accent">
                ${line.quantity}
              </button>
              <button type="button" data-qty-plus="${line.key}" class="ripple-host flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-surface-raised font-bold text-ink-secondary hover:border-accent hover:text-accent">+</button>
            </div>

            <button type="button" data-item-disc-popup="${line.key}"
              class="ripple-host rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors ${
                discAmt > 0
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-400 hover:bg-emerald-500/25'
                  : 'border-border bg-surface-raised text-ink-secondary hover:border-accent hover:text-accent'
              }">
              ${discAmt > 0 ? `-${money(discAmt)}` : '+ Disc'}
            </button>

            <div class="text-right">
              ${discAmt > 0 ? `<p class="font-nums text-[11px] text-ink-muted line-through">${money(lineGross)}</p>` : ''}
              <p class="font-nums text-sm font-bold text-ink">${money(lineNet)}</p>
            </div>
          </div>
        </div>`;
        })
        .join('');

      hydrateItemImages(linesEl);

      linesEl.querySelectorAll('[data-qty-minus]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const key = btn.dataset.qtyMinus;
          const line = cart.find((l) => l.key === key);
          if (line) setQuantity(key, line.quantity - 1);
        });
      });
      linesEl.querySelectorAll('[data-qty-plus]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const key = btn.dataset.qtyPlus;
          const line = cart.find((l) => l.key === key);
          if (line) setQuantity(key, line.quantity + 1);
        });
      });
      linesEl.querySelectorAll('[data-qty-popup]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const line = cart.find((l) => l.key === btn.dataset.qtyPopup);
          if (!line) return;
          openNumpadPopup({
            title: `Quantity: ${line.name}`,
            subtitle: `${money(line.unitPrice)} each`,
            value: line.quantity,
            min: 0,
            step: 1,
            allowDecimal: false,
            onApply: ({ value }) => setQuantity(line.key, Math.floor(value)),
          });
        });
      });
      linesEl.querySelectorAll('[data-price-popup]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const line = cart.find((l) => l.key === btn.dataset.pricePopup);
          if (!line) return;
          openNumpadPopup({
            title: `Unit Price: ${line.name}`,
            subtitle: `Qty: ${line.quantity}`,
            value: line.unitPrice,
            min: 0,
            step: 10,
            allowDecimal: true,
            onApply: ({ value }) => setCustomPrice(line.key, value),
          });
        });
      });
      linesEl.querySelectorAll('[data-item-disc-popup]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const line = cart.find((l) => l.key === btn.dataset.itemDiscPopup);
          if (!line) return;
          const lineGross = +(line.unitPrice * line.quantity).toFixed(2);
          openNumpadPopup({
            title: `Discount: ${line.name}`,
            subtitle: `Item total: ${money(lineGross)}`,
            value: line.discountValue || 0,
            allowDiscountMode: true,
            discountType: line.discountType || 'flat',
            baseAmount: lineGross,
            onApply: ({ value, type }) => setLineDiscount(line.key, type, value),
          });
        });
      });
      linesEl.querySelectorAll('[data-remove-key]').forEach((btn) => {
        btn.addEventListener('click', () => removeLine(btn.dataset.removeKey));
      });
      attachRippleAll(linesEl, '.ripple-host');
    }

    const { subtotal, itemDiscountTotal, discountedSubtotal, orderDiscAmt, taxAmount, deliveryFee, total } = computeTotals();
    totalsEl.innerHTML = `
      <div class="flex items-center justify-between text-sm font-semibold text-ink">
        <span>${t('subtotal')}</span>
        <span class="font-nums text-base font-bold">${money(subtotal)}</span>
      </div>
      ${itemDiscountTotal > 0 ? `<div class="flex items-center justify-between text-sm font-semibold text-emerald-400"><span>${t('item_discounts')}</span><span class="font-nums font-bold">-${money(itemDiscountTotal)}</span></div>` : ''}
      <div class="flex items-center justify-between gap-2 rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm">
        <span class="font-semibold text-ink">${t('order_discount')}</span>
        <div class="flex items-center gap-1.5">
          <button type="button" id="order-disc-popup-btn"
            class="ripple-host rounded-lg border px-3 py-1 text-xs font-bold transition-colors ${
              orderDiscAmt > 0
                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-400 hover:bg-emerald-500/25'
                : 'border-border bg-surface text-ink-secondary hover:border-accent hover:text-accent'
            }">
            ${orderDiscAmt > 0 ? `-${money(orderDiscAmt)}` : '+ Add Discount'}
          </button>
          ${orderDiscAmt > 0 ? `<button type="button" id="order-disc-clear-btn" title="Clear discount" class="rounded-lg px-1.5 py-1 text-xs font-bold text-ink-muted hover:bg-red-500/15 hover:text-red-400">×</button>` : ''}
        </div>
      </div>
      ${taxRate > 0 || taxAmount > 0 ? `<div class="flex items-center justify-between text-sm text-ink-secondary"><span>${t('tax')} (${taxRate}%)</span><span class="font-nums font-semibold">${money(taxAmount)}</span></div>` : ''}
      ${
        orderType === 'Delivery'
          ? `<div class="flex items-center justify-between text-sm text-ink-secondary">
               <span class="font-medium">${t('delivery_fee')}</span>
               <button type="button" id="delivery-fee-popup-btn"
                 class="ripple-host rounded-lg border border-border bg-surface-raised px-3 py-1 font-nums text-sm font-bold text-ink hover:border-accent hover:text-accent">
                 ${money(deliveryFee)} ✎
               </button>
             </div>`
          : ''
      }
      <div class="flex items-center justify-between border-t border-border pt-2.5 text-xl font-extrabold text-ink">
        <span>${t('total')}</span>
        <span class="font-nums text-accent">${money(total)}</span>
      </div>
    `;
    totalsEl.querySelector('#order-disc-clear-btn')?.addEventListener('click', () => {
      orderDiscountType = null;
      orderDiscountValue = 0;
      renderCart();
    });
    totalsEl.querySelector('#order-disc-popup-btn')?.addEventListener('click', () => {
      openNumpadPopup({
        title: t('order_discount') || 'Order Discount',
        subtitle: `Subtotal: ${money(discountedSubtotal)}`,
        value: orderDiscountValue || 0,
        allowDiscountMode: true,
        discountType: orderDiscountType || 'flat',
        baseAmount: discountedSubtotal,
        onApply: ({ value, type }) => {
          const err = validateDiscount(type, value, discountedSubtotal);
          if (err) {
            toaster.error(err);
            return;
          }
          orderDiscountType = value > 0 ? type : null;
          orderDiscountValue = value > 0 ? value : 0;
          renderCart();
        },
      });
    });
    submitBtn.disabled = cart.length === 0;
    const holdBtn = root.querySelector('#hold-bill-btn');
    if (holdBtn) holdBtn.disabled = cart.length === 0;
    const clearBtn = root.querySelector('#clear-cart-btn');
    if (clearBtn) clearBtn.disabled = cart.length === 0;

    totalsEl.querySelector('#delivery-fee-popup-btn')?.addEventListener('click', () => {
      openNumpadPopup({
        title: t('delivery_fee') || 'Delivery Fee',
        subtitle: 'Select a preset or enter custom delivery fee',
        value: deliveryFee,
        min: 0,
        step: 50,
        presets: deliveryPresets,
        onApply: ({ value }) => setDeliveryChargeOverride(value),
      });
    });
  }

  function escHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  }

  function printProformaSlip(bill) {
    const lines = bill.cart || [];
    const totals = bill.totals || {};
    const html = `
      <!doctype html><html><head><meta charset="utf-8"><title>Running Bill - ${escHtml(bill.label)}</title>
      <style>
        body { font-family: monospace; width: 280px; margin: 0 auto; padding: 12px; color: #000; font-size: 12px; }
        h2 { margin: 0 0 4px; text-align: center; font-size: 15px; }
        p { margin: 2px 0; }
        .sub { text-align: center; font-size: 11px; margin-bottom: 8px; }
        table { width: 100%; border-collapse: collapse; margin: 8px 0; border-top: 1px dashed #000; border-bottom: 1px dashed #000; }
        th, td { padding: 4px 2px; text-align: left; }
        .r { text-align: right; }
        .tot { font-size: 14px; font-weight: bold; }
      </style></head><body>
        <h2>RUNNING BILL (UNPAID)</h2>
        <p class="sub">${escHtml(bill.label)} · ${escHtml(bill.orderType)} · ${new Date(bill.pausedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</p>
        ${bill.customerName ? `<p>Customer: ${escHtml(bill.customerName)} ${bill.customerPhone ? `(${escHtml(bill.customerPhone)})` : ''}</p>` : ''}
        <table>
          <thead><tr><th>Item</th><th class="r">Qty</th><th class="r">Amt</th></tr></thead>
          <tbody>
            ${lines
              .map((l) => {
                const g = +(l.unitPrice * l.quantity).toFixed(2);
                const d = itemDiscountAmount(l.discountType, l.discountValue || 0, g);
                return `<tr><td>${escHtml(l.name)}</td><td class="r">${l.quantity}</td><td class="r">${(g - d).toLocaleString('en-PK')}</td></tr>`;
              })
              .join('')}
          </tbody>
        </table>
        <p style="display:flex;justify-content:space-between;"><span>Subtotal:</span><span>${money(totals.subtotal)}</span></p>
        ${totals.itemDiscountTotal + totals.orderDiscAmt > 0 ? `<p style="display:flex;justify-content:space-between;"><span>Discount:</span><span>-${money(totals.itemDiscountTotal + totals.orderDiscAmt)}</span></p>` : ''}
        ${totals.taxAmount > 0 ? `<p style="display:flex;justify-content:space-between;"><span>Tax:</span><span>${money(totals.taxAmount)}</span></p>` : ''}
        <p class="tot" style="display:flex;justify-content:space-between;margin-top:6px;"><span>TOTAL:</span><span>${money(totals.total)}</span></p>
        <p class="sub" style="margin-top:12px;">Proforma Slip — Pay when finished</p>
      </body></html>`;
    const w = window.open('', '_blank', 'width=340,height=520');
    if (!w) {
      toaster.error('Popup blocked — allow popups to print running bill.');
      return;
    }
    w.document.write(html);
    w.document.close();
    w.focus();
    setTimeout(() => w.print(), 150);
  }

  function openPauseBillModal() {
    if (cart.length === 0) return;
    const custName = root.querySelector('[name="customerName"]')?.value.trim() || '';
    const custPhone = root.querySelector('[name="customerPhone"]')?.value.trim() || '';
    const custAddress = root.querySelector('[name="customerAddress"]')?.value.trim() || '';
    const existing = activeHeldId ? heldBills.find((b) => b.id === activeHeldId) : null;
    const defaultLabel = existing?.label || custName || `Table / Bill #${heldBills.length + 1}`;

    const overlay = document.createElement('div');
    overlay.className = 'fixed inset-0 z-50 flex items-center justify-center p-4';
    overlay.innerHTML = `
      <div class="scrim fixed inset-0 bg-black/60 backdrop-blur-md"></div>
      <form class="modal-pop relative z-10 w-full max-w-sm rounded-2xl border border-border bg-surface p-5 shadow-modal">
        <h3 class="mb-1 font-display text-base font-bold text-ink">Pause / Hold Bill</h3>
        <p class="mb-3 text-xs text-ink-secondary">Save this order while the customer is seated so you can serve others and add more items later.</p>
        <label class="block text-xs font-semibold text-ink-secondary">Table / Customer Label
          <input name="label" required value="${escHtml(defaultLabel)}" placeholder="e.g. Table 4, Ali"
            class="mt-1 w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none" />
        </label>
        <div class="mt-4 flex justify-end gap-2">
          <button type="button" class="close-btn rounded-xl border border-border px-4 py-2 text-xs font-semibold text-ink-secondary">Cancel</button>
          <button type="submit" class="ripple-host rounded-xl bg-accent px-4 py-2 text-xs font-bold text-accent-ink hover:bg-accent-hover">Pause Bill</button>
        </div>
      </form>`;
    document.body.appendChild(overlay);
    const close = () => overlay.remove();
    overlay.querySelector('.scrim').addEventListener('click', close);
    overlay.querySelectorAll('.close-btn').forEach((b) => b.addEventListener('click', close));
    const inp = overlay.querySelector('input[name="label"]');
    inp.focus();
    inp.select();

    overlay.querySelector('form').addEventListener('submit', (e) => {
      e.preventDefault();
      const label = inp.value.trim() || defaultLabel;
      const totals = computeTotals();
      const entry = {
        id: existing ? existing.id : `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        label,
        pausedAt: new Date().toISOString(),
        businessDayKey: businessDateKey(new Date(), dayStartTime),
        orderType,
        selectedAccountId,
        customerName: custName,
        customerPhone: custPhone,
        customerAddress: custAddress,
        deliveryChargeOverride,
        orderDiscountType,
        orderDiscountValue,
        cart: cart.map((l) => ({ ...l })),
        totals,
      };
      if (existing) {
        heldBills = heldBills.map((b) => (b.id === existing.id ? entry : b));
      } else {
        heldBills = [entry, ...heldBills];
      }
      saveHeldBills(heldBills);
      activeHeldId = null;
      cart = [];
      deliveryChargeOverride = null;
      orderDiscountType = null;
      orderDiscountValue = 0;
      renderCustomerFields(false);
      renderCart();
      syncHeldBadge();
      close();
      toaster.success(`Paused "${label}" (${money(totals.total)}).`);
    });
  }

  function resumeHeldBill(billId) {
    const bill = heldBills.find((b) => b.id === billId);
    if (!bill) return;
    activeHeldId = bill.id;
    orderType = bill.orderType || 'Dine-In';
    selectedAccountId = bill.selectedAccountId || selectedAccountId;
    deliveryChargeOverride = bill.deliveryChargeOverride ?? null;
    orderDiscountType = bill.orderDiscountType || null;
    orderDiscountValue = bill.orderDiscountValue || 0;
    cart = (bill.cart || []).map((l) => ({ ...l }));
    renderOrderTypeButtons();
    renderAccountButtons();
    renderCustomerFields(false);
    const nameEl = root.querySelector('[name="customerName"]');
    const phoneEl = root.querySelector('[name="customerPhone"]');
    const addrEl = root.querySelector('[name="customerAddress"]');
    if (nameEl && bill.customerName) nameEl.value = bill.customerName;
    if (phoneEl && bill.customerPhone) phoneEl.value = bill.customerPhone;
    if (addrEl && bill.customerAddress) addrEl.value = bill.customerAddress;
    renderCart();
    const todayKey = businessDateKey(new Date(), dayStartTime);
    const billDayKey = bill.businessDayKey || businessDateKey(new Date(bill.pausedAt), dayStartTime);
    if (billDayKey !== todayKey) {
      toaster.show(`Resumed "${bill.label}" from a previous day — complete or clear when ready.`, { duration: 3500 });
    } else {
      toaster.success(`Resumed "${bill.label}". Add items or complete order.`);
    }
  }

  function openPausedBillsManager() {
    const overlay = document.createElement('div');
    overlay.className = 'fixed inset-0 z-50 flex items-center justify-center p-4';
    const todayKey = businessDateKey(new Date(), dayStartTime);
    const isPrevDay = (b) => (b.businessDayKey || businessDateKey(new Date(b.pausedAt), dayStartTime)) !== todayKey;

    function renderList() {
      const oldBillsCount = heldBills.filter(isPrevDay).length;
      overlay.innerHTML = `
        <div class="scrim fixed inset-0 bg-black/60 backdrop-blur-md"></div>
        <div class="modal-pop relative z-10 flex max-h-[84vh] w-full max-w-2xl flex-col rounded-2xl border border-border bg-surface p-5 shadow-modal">
          <div class="mb-3 flex items-center justify-between border-b border-border pb-3">
            <div>
              <h3 class="font-display text-lg font-bold text-ink">Paused / Seated Bills (${heldBills.length})</h3>
              <p class="text-xs text-ink-secondary">Resume to add more items, print a running slip, or complete final payment</p>
            </div>
            <button type="button" class="close-btn rounded-lg p-1 text-ink-muted hover:text-ink"><span class="block h-5 w-5">${iconMarkup('close')}</span></button>
          </div>
          ${
            oldBillsCount > 0
              ? `<div class="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2 text-xs">
                   <span class="font-semibold text-amber-400">⚠ ${oldBillsCount} paused bill(s) are from a previous business day.</span>
                   <button type="button" id="clear-old-held-btn" class="rounded-lg border border-amber-500/50 bg-surface px-2.5 py-1 font-bold text-amber-400 hover:bg-amber-500/20">Clear Old Bills</button>
                 </div>`
              : ''
          }
          <div class="flex flex-1 flex-col gap-2.5 overflow-y-auto pr-1">
            ${
              heldBills.length === 0
                ? '<p class="rounded-xl border border-dashed border-border p-8 text-center text-sm text-ink-muted">No paused bills right now. Use "⏸ Pause" in the cart to hold a seated customer\'s bill.</p>'
                : heldBills
                    .map((b) => {
                      const count = (b.cart || []).reduce((s, l) => s + (l.quantity || 0), 0);
                      const prev = isPrevDay(b);
                      return `
                    <div class="flex flex-wrap items-center justify-between gap-3 rounded-xl border ${prev ? 'border-amber-500/40' : 'border-border'} bg-surface-raised p-3.5">
                      <div class="min-w-0 flex-1">
                        <div class="flex items-center gap-2">
                          <span class="font-display text-sm font-bold text-ink">${escHtml(b.label)}</span>
                          <span class="rounded-md bg-accent/15 px-2 py-0.5 text-[10px] font-bold text-accent">${escHtml(b.orderType)}</span>
                          ${prev ? '<span class="rounded-md bg-amber-500/20 px-2 py-0.5 text-[10px] font-bold text-amber-400">Prev Day</span>' : ''}
                        </div>
                        <p class="mt-0.5 text-xs text-ink-muted">${count} item(s) · Paused ${new Date(b.pausedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</p>
                      </div>
                      <div class="flex items-center gap-2">
                        <span class="font-nums text-base font-extrabold text-accent">${money(b.totals?.total || 0)}</span>
                        <button type="button" data-held-print="${b.id}" class="rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs font-semibold text-ink-secondary hover:border-accent hover:text-accent">Print Bill</button>
                        <button type="button" data-held-resume="${b.id}" class="rounded-lg bg-accent px-3 py-1.5 text-xs font-bold text-accent-ink hover:bg-accent-hover">Resume</button>
                        <button type="button" data-held-del="${b.id}" class="rounded-lg border border-border px-2 py-1.5 text-xs text-ink-muted hover:border-red-500 hover:text-red-400">✕</button>
                      </div>
                    </div>`;
                    })
                    .join('')
            }
          </div>
        </div>`;

      const close = () => overlay.remove();
      overlay.querySelector('.scrim').addEventListener('click', close);
      overlay.querySelectorAll('.close-btn').forEach((b) => b.addEventListener('click', close));

      overlay.querySelectorAll('[data-held-resume]').forEach((btn) =>
        btn.addEventListener('click', () => {
          close();
          resumeHeldBill(btn.dataset.heldResume);
        })
      );
      overlay.querySelectorAll('[data-held-print]').forEach((btn) =>
        btn.addEventListener('click', () => {
          const bill = heldBills.find((x) => x.id === btn.dataset.heldPrint);
          if (bill) printProformaSlip(bill);
        })
      );
      overlay.querySelectorAll('[data-held-del]').forEach((btn) =>
        btn.addEventListener('click', () => {
          heldBills = heldBills.filter((x) => x.id !== btn.dataset.heldDel);
          if (activeHeldId === btn.dataset.heldDel) activeHeldId = null;
          saveHeldBills(heldBills);
          syncHeldBadge();
          renderList();
        })
      );
      overlay.querySelector('#clear-old-held-btn')?.addEventListener('click', async () => {
        const ok = await confirmAction({
          title: 'Clear Previous Day Bills?',
          message: 'Remove all paused bills from previous business days? Active bills from today will be kept.',
          confirmLabel: 'Clear Old Bills',
          tone: 'danger',
        });
        if (!ok) return;
        heldBills = heldBills.filter((x) => !isPrevDay(x));
        if (activeHeldId && !heldBills.some((x) => x.id === activeHeldId)) activeHeldId = null;
        saveHeldBills(heldBills);
        syncHeldBadge();
        renderList();
        toaster.success('Previous day paused bills cleared.');
      });
    }

    document.body.appendChild(overlay);
    renderList();
  }

  let placingOrder = false;

  /** Validates, then places the order through the single payment popup
   *  (opened inside placeOrder). The order is saved from placeOrder after
   *  the popup confirms. */
  async function submitOrder() {
    if (placingOrder || cart.length === 0) return;
    const customerAddress = root.querySelector('[name="customerAddress"]')?.value.trim() || null;
    if (orderType === 'Delivery' && !customerAddress) {
      toaster.error('Delivery address is required for delivery orders.');
      return;
    }
    placingOrder = true;
    try {
      await placeOrder();
    } finally {
      placingOrder = false;
    }
  }

  /** Saves the order. Returns true on success, false on failure (error already toasted). */
  async function placeOrder() {
    const submitBtn = root.querySelector('#submit-order-btn');
    const customerName = root.querySelector('[name="customerName"]')?.value.trim() || null;
    const customerPhone = root.querySelector('[name="customerPhone"]')?.value.trim() || null;
    const customerAddress = root.querySelector('[name="customerAddress"]')?.value.trim() || null;

    if (orderType === 'Delivery' && !customerAddress) {
      toaster.error('Delivery address is required for delivery orders.');
      return;
    }

    // One quick popup: change quantities, note the cash given / change returned, pick receipt copies.
    // Enter = exact payment with the default copies.
    const acct = accounts.find((a) => Number(a.id) === Number(selectedAccountId));
    const settingsNow = await posApi.settings.getAll().catch(() => ({}));
    const pay = await openPaymentPopup({
      getLines: () => cart,
      setQty: (key, qty) => setQuantity(key, qty),
      getTotal: () => computeTotals().total,
      isCash: !acct || acct.type === 'cash',
      defaultCopies: settingsNow.default_print_copies ?? 1,
    });
    if (!pay) return;

    submitBtn.disabled = true;
    submitBtn.textContent = 'Submitting...';

    try {
      let customerId = null;
      if (customerPhone && customerName) {
        try {
          const customer = await posApi.customers.upsert({ name: customerName, phone: customerPhone });
          customerId = customer.id;
          if (customerAddress) {
            await posApi.customers.addAddress(customer.id, { address: customerAddress, isDefault: true });
          }
        } catch (err) {
          console.error('[new-order] customer upsert failed (non-blocking)', err);
        }
      }

      const { deliveryFee } = computeTotals();
      const order = await posApi.orders.create({
        orderType,
        customerId,
        customerName,
        customerPhone,
        customerAddress,
        taxRate,
        deliveryCharge: deliveryFee,
        discountType: orderDiscountType,
        discountValue: orderDiscountValue,
        paymentAccountId: selectedAccountId,
        cashReceived: pay.cashReceived,
        changeReturned: pay.changeReturned,
        receivedNotes: pay.receivedNotes,
        returnedNotes: pay.returnedNotes,
        lines: cart.map((l) => ({
          itemId: l.itemId,
          name: l.name,
          nameUrdu: l.nameUrdu,
          quantity: l.quantity,
          unitPrice: l.unitPrice,
          discountType: l.discountType || null,
          discountValue: l.discountValue || 0,
        })),
      });

      lastOrderId = order.id;
      if (activeHeldId) {
        heldBills = heldBills.filter((b) => b.id !== activeHeldId);
        activeHeldId = null;
        saveHeldBills(heldBills);
        syncHeldBadge();
      }
      cart = [];
      deliveryChargeOverride = null;
      orderDiscountType = null;
      orderDiscountValue = 0;
      orderType = 'Dine-In';
      renderOrderTypeButtons();
      renderCustomerFields(false);
      renderCart();
      toaster.success(`Order #${order.id} submitted — ${money(order.total)}`);

      if (pay.copies > 0) await printAndNotify(order.id, { silent: true, copies: pay.copies });
    } catch (err) {
      toaster.error(err.message);
    } finally {
      submitBtn.disabled = cart.length === 0;
      submitBtn.textContent = 'Complete Order';
    }
  }

  function handleKeydown(event) {
    if (!document.body.contains(root)) return;
    const tag = event.target?.tagName;
    const isTyping = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'p') {
      event.preventDefault();
      if (lastOrderId) printAndNotify(lastOrderId);
      else toaster.show('No recent order to reprint yet.', { duration: 2200 });
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      if (cart.length > 0) {
        event.preventDefault();
        submitOrder();
      }
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      root.querySelector('#menu-order-search')?.focus();
      return;
    }

    if (event.key === 'F9' && cart.length > 0) {
      event.preventDefault();
      submitOrder();
    } else if (event.key === 'F8' && cart.length > 0) {
      event.preventDefault();
      openPauseBillModal();
    } else if (event.key === 'F7') {
      event.preventDefault();
      openPausedBillsManager();
    } else if (event.key === 'F6' && cart.length > 0) {
      event.preventDefault();
      root.querySelector('#order-disc-popup-btn')?.click();
    } else if (event.key === 'F4' && cart.length > 0) {
      event.preventDefault();
      clearCart();
    } else if (!isTyping) {
      if (event.key === 'Escape') {
        clearCart();
      } else if (event.key === '+' || event.key === '=') {
        const last = cart[cart.length - 1];
        if (last) {
          event.preventDefault();
          setQuantity(last.key, last.quantity + 1);
        }
      } else if (event.key === '-') {
        const last = cart[cart.length - 1];
        if (last) {
          event.preventDefault();
          setQuantity(last.key, last.quantity - 1);
        }
      } else if (event.key === '/') {
        event.preventDefault();
        root.querySelector('#menu-order-search')?.focus();
      }
    }
  }
  document.addEventListener('keydown', handleKeydown);
  root._cleanup = () => document.removeEventListener('keydown', handleKeydown);

  let deliveryPresets = [0, 50, 100, 150, 200];

  (async () => {
    try {
      const [items, cats, settings, accts] = await Promise.all([
        posApi.items.list({ onlyAvailable: false }),
        posApi.items.listCategories(),
        posApi.settings.getAll(),
        posApi.accounts.list().catch(() => []),
      ]);
      menuItems = items;
      categories = applySavedCategoryOrder(cats, settings.menu_category_order);
      accounts = accts;
      selectedAccountId = (accounts.find((a) => a.is_default) || accounts[0])?.id || null;
      taxRate = Number(settings.default_tax_rate || 0);
      deliveryCharge = Number(settings.delivery_charge || 0);
      dayStartTime = settings.day_start_time || '00:00';
      if (settings.delivery_charge_presets) {
        const parsed = String(settings.delivery_charge_presets)
          .split(',')
          .map((s) => Number(s.trim()))
          .filter((n) => Number.isFinite(n) && n >= 0);
        if (parsed.length > 0) deliveryPresets = parsed.slice(0, 8);
      }
      buildLayout();
    } catch (err) {
      toaster.error('Failed to load New Order: ' + err.message);
    }
  })();

  return root;
}
