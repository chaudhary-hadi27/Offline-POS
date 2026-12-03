'use strict';

import { posApi } from '../shell/posApi.js';
import { iconMarkup } from '../shell/icons.js';
import { attachRippleAll } from '../shell/ripple.js';
import { toaster } from '../shell/toast.js';
import { renderCategorySidebar } from '../shell/categorySidebar.js';
import { confirmAction } from '../shell/confirmDialog.js';
import { searchBarHtml } from '../shell/searchBar.js';
import { renderHeaderAccountSelector, wireHeaderAccountSelector } from './shared/accountSelector.js';
import { renderCategoryPickerHtml, wireCategoryPicker, openManageCategoriesModal } from './shared/categoryManager.js';
import { openExcelImportModal, cleanNumber } from './shared/excelImport.js';
import { paginateArray, renderPaginationBarHtml, wirePaginationBar } from './shared/pagination.js';
import { renderBentoStatCard } from './shared/bentoCard.js';
import { formatPkr, pkrWordsHint } from './shared/pkrFormat.js';
import { renderRowMenuHtml, wireRowMenus } from './shared/rowMenu.js';

function money(n) {
  return formatPkr(n);
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

export function renderInventory() {
  const root = document.createElement('div');
  root.className = 'flex h-full w-full flex-col overflow-hidden bg-surface';

  let activeTab = 'stock'; // 'stock' | 'purchases' | 'suppliers' | 'reinvestment' | 'movements' | 'links'
  let items = [];
  let categories = [];
  let accounts = [];
  let suppliers = [];
  let purchases = [];
  let movements = [];
  let menuItems = [];
  let menuLinks = [];
  let reinvestment = null;
  let fundTxns = [];

  let search = '';
  let category = 'All';
  let sortBy = 'name';
  let lowStockOnly = false;
  let highlightedId = null;
  let defaultInventoryAccountId = '';
  let invPage = 1;
  let invPageSize = 50;

  async function load() {
    let settingsMap = {};
    [items, categories, accounts, suppliers, purchases, movements, menuItems, menuLinks, reinvestment, fundTxns, settingsMap] = await Promise.all([
      posApi.inventory.list({ search, category, lowStockOnly, sortBy }),
      posApi.inventory.listCategories(),
      posApi.accounts.list(),
      posApi.suppliers.list(),
      posApi.inventory.listPurchases({ limit: 150 }),
      posApi.inventory.listMovements({ inventoryItemId: highlightedId || null, limit: 150 }),
      posApi.items.list({ onlyAvailable: false }),
      posApi.inventory.listMenuLinks(),
      posApi.inventory.reinvestmentSummary({ category: category === 'All' ? null : category, inventoryItemId: highlightedId || null }),
      posApi.inventory.listFundTxns({ limit: 80 }).catch(() => []),
      posApi.settings.getAll(),
    ]);
    const cashInHand = accounts.find((a) => !a.is_petty && a.is_default) || accounts.find((a) => !a.is_petty) || accounts[0];
    const savedId = settingsMap?.default_inventory_account_id;
    const savedExists = savedId && accounts.some((a) => String(a.id) === String(savedId));
    defaultInventoryAccountId = String(savedExists ? savedId : cashInHand?.id || '');
    render();
  }

  function render() {
    const totalValuation = items.reduce((s, i) => s + Number(i.stock_value || 0), 0);
    const lowStockCount = items.filter((i) => i.low_stock_threshold > 0 && i.current_qty <= i.low_stock_threshold).length;
    const totalSupplierDue = suppliers.reduce((s, sup) => s + Number(sup.outstanding_balance || 0), 0);
    const selectedItem = highlightedId ? items.find((i) => i.id === highlightedId) : null;

    const isStockTab = activeTab === 'stock';
    const isSupTab = activeTab === 'purchases_suppliers' || activeTab === 'purchases' || activeTab === 'suppliers';
    const showPurchaseBtn = isStockTab || isSupTab;

    root.innerHTML = `
      <header class="flex flex-wrap items-center justify-between gap-4 border-b border-border px-8 py-5 md:px-12">
        <div>
          <h1 class="font-display text-2xl font-bold text-ink">Stock &amp; Suppliers</h1>
          <p class="text-sm text-ink-secondary">Products, supplier khata, and stock budgets</p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          ${renderHeaderAccountSelector({
            id: 'inv-account-swap',
            label: 'Stock Account:',
            accounts,
            selectedId: defaultInventoryAccountId,
          })}
          ${
            isStockTab
              ? `<details class="relative">
                   <summary class="ripple-host cursor-pointer list-none rounded-xl border border-border bg-surface-raised px-3.5 py-2.5 text-sm font-semibold text-ink-secondary hover:border-accent hover:text-accent">
                     More ▾
                   </summary>
                   <div class="absolute right-0 z-30 mt-2 w-48 space-y-1.5 rounded-2xl border border-border bg-surface p-2.5 shadow-modal">
                     <button type="button" id="btn-inv-import" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-left text-xs font-semibold text-ink-secondary hover:border-accent hover:text-accent">Import Excel</button>
                     <button type="button" id="btn-inv-manage-cats" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-left text-xs font-semibold text-ink-secondary hover:border-accent hover:text-accent">Categories</button>
                   </div>
                 </details>`
              : ''
          }
          ${showPurchaseBtn ? '<button type="button" id="btn-record-purchase" class="ripple-host rounded-xl bg-accent px-4 py-2.5 text-sm font-bold text-accent-ink hover:bg-accent-hover">+ Add Purchase</button>' : ''}
          ${isStockTab ? '<button type="button" id="btn-new-item" class="ripple-host rounded-xl border border-accent px-4 py-2.5 text-sm font-semibold text-accent hover:bg-accent/10">+ New Product</button>' : ''}
        </div>
      </header>

      <div class="flex min-h-0 flex-1 overflow-hidden">
        <aside id="inv-sidebar"></aside>
        <div class="flex-1 overflow-y-auto px-8 py-6 md:px-12">
          ${
            isStockTab
              ? `<div class="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
                   ${renderBentoStatCard({ label: 'Stock Worth', value: money(totalValuation), sub: pkrWordsHint(totalValuation) || 'Total stock cost', hero: true })}
                   ${renderBentoStatCard({ label: 'Low Stock', value: `${lowStockCount} items`, variant: 'pulse', valueClass: lowStockCount > 0 ? 'text-amber-400' : 'text-ink' })}
                   ${renderBentoStatCard({ label: 'To Pay Suppliers', value: money(totalSupplierDue), sub: pkrWordsHint(totalSupplierDue), variant: 'dashes', valueClass: totalSupplierDue > 0 ? 'text-red-400' : 'text-ink' })}
                   ${renderBentoStatCard({ label: 'Budget Left', value: money(reinvestment?.reservedFundsTotal || 0), sub: pkrWordsHint(reinvestment?.reservedFundsTotal || 0), variant: 'hex', valueClass: 'text-accent' })}
                 </div>

                 <div class="mb-4 flex flex-wrap items-center gap-3">
                   <input id="inv-search" type="search" value="${esc(search)}" placeholder="Search product..." class="w-56 rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" />
                   <select id="inv-cat" class="rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">
                     <option value="All">All Categories</option>
                     ${categories.map((c) => `<option value="${esc(c)}" ${c === category ? 'selected' : ''}>${esc(c)}</option>`).join('')}
                   </select>
                   <select id="inv-sort" class="rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">
                     <option value="name" ${sortBy === 'name' ? 'selected' : ''}>Sort: Name</option>
                     <option value="qty_asc" ${sortBy === 'qty_asc' ? 'selected' : ''}>Sort: Low Stock First</option>
                     <option value="qty_desc" ${sortBy === 'qty_desc' ? 'selected' : ''}>Sort: High Stock First</option>
                     <option value="value_desc" ${sortBy === 'value_desc' ? 'selected' : ''}>Sort: Highest Value</option>
                     <option value="sold_desc" ${sortBy === 'sold_desc' ? 'selected' : ''}>Sort: Most Sold</option>
                   </select>
                   <label class="flex cursor-pointer items-center gap-2 text-sm text-ink-secondary">
                     <input id="inv-low-only" type="checkbox" ${lowStockOnly ? 'checked' : ''} class="h-4 w-4 accent-accent" /> Low Stock Only
                   </label>
                   ${
                     selectedItem
                       ? `<span class="inline-flex items-center gap-2 rounded-full bg-accent/15 px-3 py-1 text-xs font-semibold text-accent">
                            Selected: ${esc(selectedItem.name)}
                            <button type="button" id="clear-highlight" class="hover:underline">Clear</button>
                          </span>`
                       : ''
                   }
                 </div>`
              : ''
          }

          <div id="inv-tab-body"></div>
        </div>
      </div>
    `;

    renderCategorySidebar(root.querySelector('#inv-sidebar'), {
      title: 'Inventory',
      headerIcon: 'package',
      items: [
        { key: 'stock', label: 'Stock List', count: items.length },
        { key: 'purchases_suppliers', label: 'Purchases & Suppliers', count: suppliers.length },
        { key: 'reinvestment', label: 'Budgets' },
        { key: 'movements', label: 'Stock History', count: movements.length },
        { key: 'links', label: 'Auto-Deduct', count: menuLinks.length },
      ],
      activeKey: activeTab,
      onSelect: (key) => {
        activeTab = key;
        render();
      },
    });

    const body = root.querySelector('#inv-tab-body');
    if (activeTab === 'stock') body.innerHTML = renderStockTab();
    else if (activeTab === 'purchases_suppliers' || activeTab === 'purchases' || activeTab === 'suppliers') {
      body.innerHTML = renderPurchasesAndSuppliersTab();
    } else if (activeTab === 'reinvestment') body.innerHTML = renderReinvestmentTab();
    else if (activeTab === 'movements') body.innerHTML = renderMovementsTab();
    else body.innerHTML = renderLinksTab();

    attachRippleAll(root, '.ripple-host');
    wireEvents();
  }

  function renderStockTab() {
    const pg = paginateArray(items, invPage, invPageSize);
    invPage = pg.page;
    return `
      <div class="overflow-x-auto rounded-2xl border border-border bg-surface p-4">
        <table class="w-full text-left text-sm">
          <thead class="border-b border-border text-xs uppercase text-ink-muted">
            <tr>
              <th class="px-3 py-2.5">Product</th>
              <th class="px-3 py-2.5">Category</th>
              <th class="px-3 py-2.5 text-right">Stock</th>
              <th class="px-3 py-2.5 text-right">Purchased</th>
              <th class="px-3 py-2.5 text-right">Sold</th>
              <th class="px-3 py-2.5 text-right">Avg Cost</th>
              <th class="px-3 py-2.5 text-right">Sell Price</th>
              <th class="px-3 py-2.5 text-right">Valuation</th>
              <th class="px-3 py-2.5 text-right">Actions</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-border">
            ${
              pg.items.length === 0
                ? '<tr><td colspan="9" class="px-3 py-8 text-center text-ink-muted">No inventory items yet. Click "+ New Product" or "Import Excel" to add stock.</td></tr>'
                : pg.items
                    .map((it) => {
                      const isLow = it.low_stock_threshold > 0 && it.current_qty <= it.low_stock_threshold;
                      const isHigh = highlightedId === it.id;
                      return `
                      <tr class="${isHigh ? 'bg-accent/10' : ''} cursor-pointer hover:bg-surface-raised" data-highlight="${it.id}">
                        <td class="px-3 py-2.5 font-semibold text-ink">
                          ${esc(it.name)}
                          ${isLow ? '<span class="ml-1.5 rounded-full bg-red-500/15 px-2 py-0.5 text-[10px] font-bold text-red-400">LOW</span>' : ''}
                        </td>
                        <td class="px-3 py-2.5 text-ink-secondary">${esc(it.category)}</td>
                        <td class="px-3 py-2.5 text-right font-nums font-semibold ${isLow ? 'text-red-400' : 'text-ink'}">${it.current_qty} ${esc(it.unit)}</td>
                        <td class="px-3 py-2.5 text-right font-nums text-ink-secondary">${it.total_purchased_qty}</td>
                        <td class="px-3 py-2.5 text-right font-nums text-ink-secondary">${it.total_sold_qty}</td>
                        <td class="px-3 py-2.5 text-right font-nums">${money(it.avg_cost)}</td>
                        <td class="px-3 py-2.5 text-right font-nums text-ink-secondary">${money(it.selling_price)}</td>
                        <td class="px-3 py-2.5 text-right font-nums font-semibold text-ink">${money(it.stock_value)}</td>
                        <td class="px-3 py-2.5 text-right">
                          <div class="inline-flex items-center gap-1.5">
                            <button type="button" data-buy="${it.id}" class="rounded-lg border border-accent px-2.5 py-1 text-xs font-medium text-accent hover:bg-accent hover:text-accent-ink">Buy</button>
                            ${renderRowMenuHtml({
                              items: [
                                { label: 'Adjust Stock', attrs: `data-adjust="${it.id}"` },
                                { label: 'Delete Product', attrs: `data-del-item="${it.id}"`, danger: true },
                              ],
                            })}
                          </div>
                        </td>
                      </tr>`;
                    })
                    .join('')
            }
          </tbody>
        </table>
      </div>
      ${renderPaginationBarHtml({ ...pg, idPrefix: 'inv-pg' })}`;
  }

  function renderPurchasesAndSuppliersTab() {
    const totalDues = +suppliers.reduce((s, sup) => s + Number(sup.outstanding_balance || 0), 0).toFixed(2);
    const totalAdvance = +suppliers.reduce((s, sup) => s + Number(sup.advance_balance || 0), 0).toFixed(2);
    const totalBought = +purchases.reduce((s, p) => s + Number(p.total_cost || 0), 0).toFixed(2);
    const pg = paginateArray(purchases, invPage, invPageSize);
    invPage = pg.page;

    return `
      <div class="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-3">
        ${renderBentoStatCard({ label: 'To Pay Suppliers', value: money(totalDues), sub: pkrWordsHint(totalDues) || 'Total dues', variant: 'dashes', valueClass: totalDues > 0 ? 'text-red-400' : 'text-ink' })}
        ${renderBentoStatCard({ label: 'Total Bought', value: money(totalBought), sub: `${purchases.length} purchases`, hero: true })}
        ${renderBentoStatCard({ label: 'Advance Paid', value: money(totalAdvance), sub: pkrWordsHint(totalAdvance), variant: 'orb', valueClass: 'text-emerald-400' })}
      </div>

      <div class="mb-5 rounded-2xl border border-border bg-surface p-5">
        <div class="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 class="font-display text-base font-bold text-ink">Supplier Khata Boxes</h3>
            <p class="text-xs text-ink-secondary">Click any box to see full khata, pay due, or return stock</p>
          </div>
          <div class="flex flex-wrap gap-2">
            <button type="button" id="btn-combined-report" class="ripple-host rounded-xl border border-border bg-surface-raised px-3 py-1.5 text-xs font-semibold text-ink-secondary hover:border-accent hover:text-accent">Combined Report</button>
            <button type="button" id="btn-new-supplier" class="ripple-host rounded-xl bg-accent px-3.5 py-1.5 text-xs font-bold text-accent-ink hover:bg-accent-hover">+ New Supplier</button>
          </div>
        </div>
        ${
          suppliers.length === 0
            ? '<p class="rounded-xl border border-dashed border-border p-6 text-center text-sm text-ink-muted">No suppliers yet. Click "+ New Supplier" to add one.</p>'
            : `<div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                ${suppliers
                  .map((s) => {
                    const due = Number(s.outstanding_balance || 0);
                    const adv = Number(s.advance_balance || 0);
                    return `
                    <div role="button" tabindex="0" data-open-ledger="${s.id}"
                      class="group cursor-pointer rounded-2xl border border-border bg-surface-raised p-4 transition-all hover:border-accent/55">
                      <div class="flex items-start justify-between gap-2">
                        <div class="min-w-0">
                          <p class="truncate font-display text-sm font-bold text-ink group-hover:text-accent">${esc(s.name)}</p>
                          <p class="text-[11px] text-ink-muted">${esc(s.phone || 'No phone')}</p>
                        </div>
                        <div class="flex items-center gap-1.5">
                          <span class="rounded-full px-2 py-0.5 text-[10px] font-bold ${due > 0 ? 'bg-red-500/15 text-red-400' : 'bg-emerald-500/15 text-emerald-400'}">
                            ${due > 0 ? 'Due' : 'Clear'}
                          </span>
                          ${renderRowMenuHtml({
                            items: [
                              { label: 'Open Khata', attrs: `data-open-ledger="${s.id}"` },
                              { label: 'Delete Supplier', attrs: `data-del-supplier="${s.id}"`, danger: true },
                            ],
                          })}
                        </div>
                      </div>
                      <div class="mt-3">
                        <p class="text-[11px] uppercase text-ink-muted">To Pay</p>
                        <p class="font-nums text-xl font-extrabold ${due > 0 ? 'text-red-400' : 'text-ink'}">${money(due)}</p>
                        ${adv > 0 ? `<p class="text-[11px] text-emerald-400">Advance: ${money(adv)}</p>` : ''}
                      </div>
                      <div class="mt-3 flex items-center justify-between border-t border-border pt-2.5">
                        <button type="button" data-buy-supplier="${s.id}" class="rounded-lg bg-accent px-2.5 py-1 text-xs font-bold text-accent-ink hover:bg-accent-hover">+ Buy</button>
                        <span class="text-[11px] font-semibold text-ink-secondary group-hover:text-accent">Open Khata →</span>
                      </div>
                    </div>`;
                  })
                  .join('')}
              </div>`
        }
      </div>

      <details class="rounded-2xl border border-border bg-surface p-4">
        <summary class="cursor-pointer font-display text-sm font-bold text-ink">View Past Purchases (${purchases.length})</summary>
        <div class="mt-3 overflow-x-auto">
          <table class="w-full text-left text-sm">
            <thead class="border-b border-border text-xs uppercase text-ink-muted">
              <tr>
                <th class="px-3 py-2">Date</th>
                <th class="px-3 py-2">Invoice</th>
                <th class="px-3 py-2">Product</th>
                <th class="px-3 py-2">Supplier</th>
                <th class="px-3 py-2 text-right">Qty</th>
                <th class="px-3 py-2 text-right">Total</th>
                <th class="px-3 py-2">Status</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-border">
              ${
                pg.items.length === 0
                  ? '<tr><td colspan="7" class="px-3 py-8 text-center text-ink-muted">No purchases yet.</td></tr>'
                  : pg.items
                      .map((p) => {
                        const st = p.payment_status || (p.payment_mode === 'credit' ? 'UNPAID' : 'PAID');
                        return `
                    <tr>
                      <td class="px-3 py-2 text-xs text-ink-secondary">${esc(p.purchase_date || String(p.created_at).slice(0, 10))}</td>
                      <td class="px-3 py-2 text-xs text-ink-muted">${esc(p.invoice_no || `#${p.id}`)}</td>
                      <td class="px-3 py-2 font-medium text-ink">${esc(p.item_name)}</td>
                      <td class="px-3 py-2 text-ink-secondary">${esc(p.supplier_name || '—')}</td>
                      <td class="px-3 py-2 text-right font-nums">${p.quantity} ${esc(p.unit)}</td>
                      <td class="px-3 py-2 text-right font-nums font-semibold text-ink">${money(p.total_cost)}</td>
                      <td class="px-3 py-2 text-xs font-semibold ${st === 'PAID' ? 'text-emerald-400' : st === 'PARTIAL' ? 'text-amber-400' : 'text-red-400'}">${esc(st)}</td>
                    </tr>`;
                      })
                      .join('')
              }
            </tbody>
          </table>
          ${renderPaginationBarHtml({ ...pg, idPrefix: 'inv-pg' })}
        </div>
      </details>`;
  }

  function renderReinvestmentTab() {
    const t = reinvestment?.totals || {};
    const list = reinvestment?.items || [];
    const funds = reinvestment?.funds || [];
    const totalCash = Number(reinvestment?.totalCashAndBank || 0);
    const reserved = Number(reinvestment?.reservedFundsTotal || 0);
    const available = Number(reinvestment?.availableFunds || 0);
    const totalAllocated = +funds.reduce((s, f) => s + Number(f.allocated_total || 0), 0).toFixed(2);
    const totalUsed = +funds.reduce((s, f) => s + Number(f.spent_total || 0), 0).toFixed(2);

    return `
      <div class="mb-3 rounded-xl border border-border bg-surface px-4 py-2.5 text-xs text-ink-secondary">
        <strong class="text-ink">How Budgets Work:</strong> Budgets set aside money from your shop&apos;s Cash &amp; Bank for stock so you don&apos;t spend it elsewhere. To add new cash from outside, go to <strong class="text-ink">Cash &amp; Bank → + Cash In</strong>.
      </div>
      <div class="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div class="rounded-2xl border border-border bg-surface-raised p-4">
          <p class="text-xs font-medium uppercase text-ink-muted">Money Set Aside</p>
          <p class="mt-1 font-nums text-xl font-bold text-ink">${money(totalAllocated)}</p>
          ${pkrWordsHint(totalAllocated) ? `<p class="text-[10px] text-ink-muted">${esc(pkrWordsHint(totalAllocated))}</p>` : ''}
        </div>
        <div class="rounded-2xl border border-border bg-surface-raised p-4">
          <p class="text-xs font-medium uppercase text-ink-muted">Spent on Stock</p>
          <p class="mt-1 font-nums text-xl font-bold text-ink">${money(totalUsed)}</p>
          ${pkrWordsHint(totalUsed) ? `<p class="text-[10px] text-ink-muted">${esc(pkrWordsHint(totalUsed))}</p>` : ''}
        </div>
        <div class="rounded-2xl border border-amber-500/40 bg-surface-raised p-4">
          <p class="text-xs font-medium uppercase text-amber-400">Left in Budgets</p>
          <p class="mt-1 font-nums text-xl font-bold text-amber-400">${money(reserved)}</p>
          <p class="mt-0.5 text-[10px] text-ink-muted">${pkrWordsHint(reserved) || 'Locked for stock'}</p>
        </div>
        <div class="rounded-2xl border border-emerald-500/30 bg-surface-raised p-4">
          <p class="text-xs font-medium uppercase text-emerald-400">Free Cash (Not in Budgets)</p>
          <p class="mt-1 font-nums text-xl font-bold text-emerald-400">${money(available)}</p>
          <p class="mt-0.5 text-[10px] text-ink-muted">Out of ${money(totalCash)} Cash &amp; Bank</p>
        </div>
      </div>

      <div class="mb-6 rounded-2xl border border-border bg-surface p-5">
        <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 class="font-display text-base font-bold text-ink">Reserved Stock Budgets</h3>
            <p class="text-xs text-ink-secondary">Allocate cash for restocking and spend directly from a budget with one click</p>
          </div>
          <div class="flex flex-wrap gap-2">
            ${funds.length >= 2 ? '<button type="button" id="btn-fund-transfer" class="ripple-host rounded-xl border border-border bg-surface-raised px-3 py-1.5 text-xs font-semibold text-ink-secondary hover:border-accent hover:text-accent">Transfer Between Budgets</button>' : ''}
            <button type="button" id="btn-new-fund" class="ripple-host rounded-xl bg-accent px-3.5 py-1.5 text-xs font-bold text-accent-ink hover:bg-accent-hover">+ New Budget</button>
          </div>
        </div>
        ${
          funds.length === 0
            ? '<p class="rounded-xl border border-dashed border-border p-6 text-center text-sm text-ink-muted">No stock budgets yet. Create one (e.g. "Beverages Restock Budget") to reserve money.</p>'
            : `<div class="grid grid-cols-1 gap-3 md:grid-cols-2">
                ${funds
                  .map((f) => {
                    const alloc = Number(f.allocated_total || 0);
                    const spent = Number(f.spent_total || 0);
                    const released = Number(f.released_total || 0);
                    const bal = Number(f.balance || 0);
                    const usedPct = alloc > 0 ? Math.min(100, Math.round((spent / alloc) * 100)) : 0;
                    const linkedItem = f.inventory_item_id ? list.find((it) => Number(it.id) === Number(f.inventory_item_id)) : null;
                    const itemSales = Number(linkedItem?.total_sold_revenue || 0);
                    const itemCost = Number(linkedItem?.total_cogs || 0);
                    const itemProfit = Number(linkedItem?.gross_profit || 0);
                    const barMax = Math.max(spent, itemSales, Math.abs(itemProfit), 1);
                    return `
                    <div class="rounded-xl border border-border bg-surface-raised p-4">
                      <div class="flex items-start justify-between gap-2">
                        <div>
                          <p class="font-display text-sm font-bold text-ink">${esc(f.name)}</p>
                          <p class="text-xs text-ink-muted">${f.item_name ? `Item: ${esc(f.item_name)}` : f.category ? `Group: ${esc(f.category)}` : 'General Budget'}</p>
                        </div>
                        <div class="flex items-start gap-2 text-right">
                          <div>
                            <span class="font-nums text-lg font-bold text-accent">${money(bal)}</span>
                            <span class="block text-[10px] text-ink-muted">Money Left</span>
                          </div>
                          ${renderRowMenuHtml({
                            items: [
                              { label: 'Delete Budget', attrs: `data-del-fund="${f.id}"`, danger: true },
                            ],
                          })}
                        </div>
                      </div>
                      <div class="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-surface">
                        <div class="h-full rounded-full bg-accent transition-all" style="width:${usedPct}%"></div>
                      </div>
                      <div class="mt-2.5 grid grid-cols-3 gap-2 border-t border-border pt-2.5 text-[11px]">
                        <div><span class="block text-ink-muted">Added</span><strong class="font-nums text-ink">${money(alloc)}</strong></div>
                        <div><span class="block text-ink-muted">Spent</span><strong class="font-nums text-ink">${money(spent)}</strong></div>
                        <div><span class="block text-ink-muted">Taken Out</span><strong class="font-nums text-ink-secondary">${money(released)}</strong></div>
                      </div>
                      ${
                        linkedItem
                          ? `<div class="mt-2.5 rounded-lg border border-border/70 bg-surface p-2.5 space-y-1.5 text-[11px]">
                               <div class="flex items-center justify-between">
                                 <span class="font-semibold text-ink-secondary">${esc(linkedItem.name)} Profit</span>
                                 <span class="font-nums font-bold ${itemProfit >= 0 ? 'text-emerald-400' : 'text-red-400'}">${money(itemProfit)}</span>
                               </div>
                               <div class="space-y-1">
                                 <div class="flex items-center gap-2"><span class="w-10 text-ink-muted">Sales</span><div class="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-raised"><div class="h-full rounded-full bg-accent" style="width:${Math.min(100, Math.max(0, Math.round((itemSales / barMax) * 100)))}%"></div></div><span class="font-nums text-ink">${money(itemSales)}</span></div>
                                 <div class="flex items-center gap-2"><span class="w-10 text-ink-muted">Cost</span><div class="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-raised"><div class="h-full rounded-full bg-ink-muted" style="width:${Math.min(100, Math.max(0, Math.round((itemCost / barMax) * 100)))}%"></div></div><span class="font-nums text-ink-secondary">${money(itemCost)}</span></div>
                               </div>
                             </div>`
                          : ''
                      }
                      <div class="mt-3 flex flex-wrap gap-1.5">
                        <button type="button" data-fund-alloc="${f.id}" class="rounded-lg bg-accent px-2.5 py-1 text-xs font-bold text-accent-ink hover:bg-accent-hover">+ Add Money</button>
                        ${bal > 0 ? `<button type="button" data-fund-use="${f.id}" data-fund-item="${f.inventory_item_id || ''}" class="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-xs font-bold text-emerald-400 hover:bg-emerald-500/20">Buy Stock</button>` : ''}
                        ${bal > 0 ? `<button type="button" data-fund-release="${f.id}" class="rounded-lg border border-border px-2.5 py-1 text-xs font-medium text-ink-secondary hover:border-accent">Take Out</button>` : ''}
                      </div>
                    </div>`;
                  })
                  .join('')}
              </div>`
        }
      </div>

      ${
        fundTxns.length > 0
          ? `<details class="mb-4 rounded-2xl border border-border bg-surface p-4">
              <summary class="cursor-pointer font-display text-sm font-bold text-ink">View Budget Transaction History (${fundTxns.length})</summary>
              <div class="mt-3 overflow-x-auto">
                <table class="w-full text-left text-xs">
                  <thead class="border-b border-border uppercase text-ink-muted">
                    <tr><th class="px-2.5 py-2">Date</th><th class="px-2.5 py-2">Budget</th><th class="px-2.5 py-2">Type</th><th class="px-2.5 py-2 text-right">Amount</th><th class="px-2.5 py-2 text-right">Balance After</th><th class="px-2.5 py-2">Notes</th></tr>
                  </thead>
                  <tbody class="divide-y divide-border">
                    ${fundTxns
                      .slice(0, 30)
                      .map(
                        (ft) => `
                      <tr>
                        <td class="px-2.5 py-1.5 text-ink-muted">${esc(String(ft.created_at).slice(0, 16))}</td>
                        <td class="px-2.5 py-1.5 font-semibold text-ink">${esc(ft.fund_name)}</td>
                        <td class="px-2.5 py-1.5 uppercase text-ink-secondary">${esc(ft.txn_type.replace(/_/g, ' '))}</td>
                        <td class="px-2.5 py-1.5 text-right font-nums font-semibold">${money(ft.amount)}</td>
                        <td class="px-2.5 py-1.5 text-right font-nums">${money(ft.balance_after)}</td>
                        <td class="px-2.5 py-1.5 text-ink-secondary">${esc(ft.notes || '—')}</td>
                      </tr>`
                      )
                      .join('')}
                  </tbody>
                </table>
              </div>
            </details>`
          : ''
      }

      <details class="rounded-2xl border border-border bg-surface p-4">
        <summary class="cursor-pointer font-display text-sm font-bold text-ink">View Product-Wise Profit &amp; Stock Breakdown (${list.length} items)</summary>
        <div class="mt-3 mb-3 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <div class="rounded-xl border border-border bg-surface-raised p-3"><p class="text-[11px] uppercase text-ink-muted">Initial Inv.</p><p class="mt-1 font-nums text-base font-bold text-ink">${money(t.initialInvestment)}</p></div>
          <div class="rounded-xl border border-border bg-surface-raised p-3"><p class="text-[11px] uppercase text-ink-muted">Sales Revenue</p><p class="mt-1 font-nums text-base font-bold text-ink">${money(t.salesRevenue)}</p></div>
          <div class="rounded-xl border border-border bg-surface-raised p-3"><p class="text-[11px] uppercase text-ink-muted">COGS</p><p class="mt-1 font-nums text-base font-bold text-ink">${money(t.cogs)}</p></div>
          <div class="rounded-xl border border-border bg-surface-raised p-3"><p class="text-[11px] uppercase text-ink-muted">Gross Profit</p><p class="mt-1 font-nums text-base font-bold text-emerald-400">${money(t.grossProfit)}</p></div>
          <div class="rounded-xl border border-border bg-surface-raised p-3"><p class="text-[11px] uppercase text-ink-muted">Reinvested</p><p class="mt-1 font-nums text-base font-bold text-accent">${money(t.reinvestedAmount)}</p></div>
          <div class="rounded-xl border border-border bg-surface-raised p-3"><p class="text-[11px] uppercase text-ink-muted">Stock Value</p><p class="mt-1 font-nums text-base font-bold text-ink">${money(t.remainingInventoryValue)}</p></div>
        </div>
        <div class="overflow-x-auto">
          <table class="w-full text-left text-sm">
            <thead class="border-b border-border text-xs uppercase text-ink-muted">
              <tr>
                <th class="px-3 py-2.5">Product</th>
                <th class="px-3 py-2.5 text-right">Initial Inv.</th>
                <th class="px-3 py-2.5 text-right">Sales Rev.</th>
                <th class="px-3 py-2.5 text-right">COGS</th>
                <th class="px-3 py-2.5 text-right">Gross Profit</th>
                <th class="px-3 py-2.5 text-right">Reinvested</th>
                <th class="px-3 py-2.5 text-right">Remaining Value</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-border">
              ${list
                .map(
                  (it) => `
                <tr class="${it.id === highlightedId ? 'bg-accent/10' : ''}">
                  <td class="px-3 py-2.5 font-semibold text-ink">${esc(it.name)} <span class="text-xs font-normal text-ink-muted">(${esc(it.category)})</span></td>
                  <td class="px-3 py-2.5 text-right font-nums">${money(it.initial_investment)}</td>
                  <td class="px-3 py-2.5 text-right font-nums">${money(it.total_sold_revenue)}</td>
                  <td class="px-3 py-2.5 text-right font-nums">${money(it.total_cogs)}</td>
                  <td class="px-3 py-2.5 text-right font-nums font-semibold ${it.gross_profit >= 0 ? 'text-emerald-400' : 'text-red-400'}">${money(it.gross_profit)}</td>
                  <td class="px-3 py-2.5 text-right font-nums font-semibold text-accent">${money(it.reinvested_amount)}</td>
                <td class="px-3 py-2.5 text-right font-nums">${money(it.remaining_value)}</td>
              </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>
      </details>`;
  }

  function renderMovementsTab() {
    const pg = paginateArray(movements, invPage, invPageSize);
    invPage = pg.page;
    return `
      <div class="overflow-x-auto rounded-2xl border border-border bg-surface p-4">
        <table class="w-full text-left text-sm">
          <thead class="border-b border-border text-xs uppercase text-ink-muted">
            <tr>
              <th class="px-3 py-2.5">Date</th>
              <th class="px-3 py-2.5">Product</th>
              <th class="px-3 py-2.5">Type</th>
              <th class="px-3 py-2.5 text-right">Change</th>
              <th class="px-3 py-2.5 text-right">Stock After</th>
              <th class="px-3 py-2.5 text-right">Value</th>
              <th class="px-3 py-2.5">Notes</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-border">
            ${
              pg.items.length === 0
                ? '<tr><td colspan="7" class="px-3 py-8 text-center text-ink-muted">No stock movements recorded yet.</td></tr>'
                : pg.items
                    .map(
                      (m) => `
                  <tr>
                    <td class="px-3 py-2 text-xs text-ink-secondary">${esc(String(m.created_at).slice(0, 16))}</td>
                    <td class="px-3 py-2 font-medium text-ink">${esc(m.item_name)}</td>
                    <td class="px-3 py-2 text-xs uppercase text-ink-secondary">${esc(m.movement_type)}</td>
                    <td class="px-3 py-2 text-right font-nums font-semibold ${m.qty_change >= 0 ? 'text-emerald-400' : 'text-red-400'}">${m.qty_change >= 0 ? '+' : ''}${m.qty_change} ${esc(m.unit)}</td>
                    <td class="px-3 py-2 text-right font-nums">${m.qty_after} ${esc(m.unit)}</td>
                    <td class="px-3 py-2 text-right font-nums">${money(m.total_value)}</td>
                    <td class="px-3 py-2 text-ink-secondary">${esc(m.notes || '—')}</td>
                  </tr>`
                    )
                    .join('')
            }
          </tbody>
        </table>
      </div>
      ${renderPaginationBarHtml({ ...pg, idPrefix: 'inv-pg' })}`;
  }

  function renderLinksTab() {
    return `
      <div class="rounded-2xl border border-border bg-surface p-5">
        <div class="mb-4 flex items-center justify-between">
          <div>
            <h3 class="font-display text-base font-bold text-ink">Menu Item &rarr; Inventory Auto-Deduction</h3>
            <p class="text-xs text-ink-secondary">When a linked menu item is sold in New Order, its inventory stock decreases automatically.</p>
          </div>
          <button type="button" id="btn-add-link" class="rounded-xl bg-accent px-3.5 py-2 text-sm font-bold text-accent-ink hover:bg-accent-hover">+ Link Item</button>
        </div>
        <table class="w-full text-left text-sm">
          <thead class="border-b border-border text-xs uppercase text-ink-muted">
            <tr><th class="px-3 py-2">Menu Item</th><th class="px-3 py-2">Inventory Product</th><th class="px-3 py-2 text-right">Qty Deducted Per Sale</th><th class="px-3 py-2 text-right">Action</th></tr>
          </thead>
          <tbody class="divide-y divide-border">
            ${
              menuLinks.length === 0
                ? '<tr><td colspan="4" class="px-3 py-8 text-center text-ink-muted">No links configured yet.</td></tr>'
                : menuLinks
                    .map(
                      (l) => `
                  <tr>
                    <td class="px-3 py-2.5 font-medium text-ink">${esc(l.menu_item_name)}</td>
                    <td class="px-3 py-2.5 text-ink-secondary">${esc(l.inventory_item_name)}</td>
                    <td class="px-3 py-2.5 text-right font-nums">${l.qty_per_sale} ${esc(l.unit)}</td>
                    <td class="px-3 py-2.5 text-right">
                      <button type="button" data-unlink-menu="${l.menu_item_id}" data-unlink-inv="${l.inventory_item_id}" class="text-xs font-medium text-red-400 hover:underline">Remove</button>
                    </td>
                  </tr>`
                    )
                    .join('')
            }
          </tbody>
        </table>
      </div>
      </details>`;
  }

  function wireEvents() {
    wireRowMenus(root);
    root.querySelectorAll('[data-del-item]').forEach((btn) =>
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const id = Number(btn.dataset.delItem);
        const it = items.find((x) => Number(x.id) === id);
        if (!it) return;
        const qty = Number(it.current_qty || 0);
        if (qty <= 0.001) {
          const ok = await confirmAction({
            title: 'Delete Product?',
            message: `Remove "${it.name}" from Stock? Past bills and purchase history stay safe.`,
            confirmLabel: 'Delete',
          });
          if (!ok) return;
          try {
            await posApi.inventory.deleteItem(id);
            toaster.success('Product deleted.');
            load();
          } catch (err) {
            toaster.error(err.message);
          }
          return;
        }
        openModal(
          `Delete "${it.name}"`,
          `
          <div class="rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-ink-secondary">
            This product still has <strong class="text-ink">${qty} ${esc(it.unit)}</strong> in stock. What should happen to it?
          </div>
          <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Choose Action</span>
            <select name="mode" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">
              <option value="empty">Empty Stock (Set Qty to 0) &amp; Delete</option>
              <option value="keep">Delete Product (Keep Past History Only)</option>
            </select></label>
          `,
          async (fd) => {
            if (fd.get('mode') === 'empty') {
              await posApi.inventory.adjust({ inventoryItemId: id, qtyChange: -qty, notes: 'Emptied before product delete' });
            }
            await posApi.inventory.deleteItem(id);
            toaster.success('Product deleted.');
          }
        );
      })
    );
    root.querySelectorAll('[data-del-supplier]').forEach((btn) =>
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const id = Number(btn.dataset.delSupplier);
        const sup = suppliers.find((x) => Number(x.id) === id);
        if (!sup) return;
        const due = Number(sup.outstanding_balance || 0);
        if (due <= 0.01) {
          const ok = await confirmAction({
            title: 'Delete Supplier?',
            message: `Remove "${sup.name}"? Past bills and purchase history stay safe.`,
            confirmLabel: 'Delete',
          });
          if (!ok) return;
          try {
            await posApi.suppliers.delete(id);
            toaster.success('Supplier deleted.');
            load();
          } catch (err) {
            toaster.error(err.message);
          }
          return;
        }
        const acctOpts = accounts
          .filter((a) => !a.is_petty)
          .map((a) => `<option value="${a.id}" ${String(a.id) === String(defaultInventoryAccountId) ? 'selected' : ''}>${esc(a.name)} (${money(a.current_balance)})</option>`)
          .join('');
        const ov = openModal(
          `Delete "${sup.name}"`,
          `
          <div class="rounded-xl border border-red-500/35 bg-red-500/10 p-3 text-xs text-ink-secondary">
            You still owe <strong class="font-nums text-red-400">${money(due)}</strong> to this supplier. What should happen to their Khata?
          </div>
          <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Choose Action</span>
            <select id="del-sup-mode" name="mode" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">
              <option value="pay">Pay Full ${money(due)} Now &amp; Delete</option>
              <option value="archive">Remove Supplier (Keep Khata in "Who We Owe")</option>
            </select></label>
          <label id="del-sup-acct" class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Pay From Account</span>
            <select name="accountId" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">${acctOpts}</select></label>
          `,
          async (fd) => {
            if (fd.get('mode') === 'pay') {
              const acctId = Number(fd.get('accountId'));
              const openPayables = await posApi.payables.list({ supplierId: id, status: 'OPEN' });
              for (const p of openPayables) {
                const rem = Number(p.remaining_amount ?? (p.total_amount - p.paid_amount));
                if (rem > 0.005) {
                  await posApi.payables.pay({ payableId: p.id, accountId: acctId, amount: rem, notes: 'Settled before supplier delete' });
                }
              }
              await posApi.suppliers.delete(id);
            } else {
              await posApi.suppliers.delete(id, { forceArchive: true });
            }
            toaster.success('Supplier removed.');
          }
        );
        const modeEl = ov.querySelector('#del-sup-mode');
        const acctWrap = ov.querySelector('#del-sup-acct');
        modeEl.addEventListener('change', () => acctWrap.classList.toggle('hidden', modeEl.value !== 'pay'));
      })
    );
    root.querySelectorAll('[data-del-fund]').forEach((btn) =>
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const id = Number(btn.dataset.delFund);
        const f = (reinvestment?.funds || []).find((x) => Number(x.id) === id);
        if (!f) return;
        const bal = Number(f.balance || 0);
        if (bal <= 0.01) {
          const ok = await confirmAction({
            title: 'Delete Budget?',
            message: `Remove "${f.name}"?`,
            confirmLabel: 'Delete',
          });
          if (!ok) return;
          try {
            await posApi.inventory.deleteFund(id);
            toaster.success('Budget deleted.');
            load();
          } catch (err) {
            toaster.error(err.message);
          }
          return;
        }
        const otherFunds = (reinvestment?.funds || []).filter((x) => Number(x.id) !== id);
        const otherOpts = otherFunds.map((x) => `<option value="${x.id}">${esc(x.name)} (${money(x.balance)})</option>`).join('');
        const ov = openModal(
          `Delete "${f.name}"`,
          `
          <div class="rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-ink-secondary">
            This budget still has <strong class="font-nums text-accent">${money(bal)}</strong> left. Move or return this money first:
          </div>
          <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Where should the money go?</span>
            <select id="del-fund-mode" name="mode" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">
              <option value="release">Return to Cash / Bank &amp; Delete</option>
              ${otherFunds.length > 0 ? '<option value="move">Move to Another Budget &amp; Delete</option>' : ''}
            </select></label>
          ${
            otherFunds.length > 0
              ? `<label id="del-fund-target" class="hidden text-sm"><span class="mb-1 block font-medium text-ink-secondary">Target Budget</span>
                  <select name="toFundId" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">${otherOpts}</select></label>`
              : ''
          }
          `,
          async (fd) => {
            if (fd.get('mode') === 'move' && fd.get('toFundId')) {
              await posApi.inventory.transferFunds({ fromFundId: id, toFundId: Number(fd.get('toFundId')), amount: bal, notes: 'Moved before budget delete' });
            } else {
              await posApi.inventory.releaseFund({ fundId: id, amount: bal, notes: 'Returned before budget delete' });
            }
            await posApi.inventory.deleteFund(id);
            toaster.success('Budget deleted.');
          }
        );
        const modeEl = ov.querySelector('#del-fund-mode');
        const targetWrap = ov.querySelector('#del-fund-target');
        if (targetWrap) modeEl.addEventListener('change', () => targetWrap.classList.toggle('hidden', modeEl.value !== 'move'));
      })
    );
    const activeRows = activeTab === 'stock' ? items : activeTab === 'purchases' ? purchases : movements;
    const pg = paginateArray(activeRows, invPage, invPageSize);
    wirePaginationBar(root, {
      idPrefix: 'inv-pg',
      page: pg.page,
      totalPages: pg.totalPages,
      onPageChange: (next) => {
        invPage = next;
        render();
      },
      onPageSizeChange: (nextSize) => {
        invPageSize = nextSize;
        invPage = 1;
        render();
      },
    });
    root.querySelector('#inv-search')?.addEventListener('input', (e) => {
      search = e.target.value;
      load();
    });
    root.querySelector('#inv-cat')?.addEventListener('change', (e) => {
      category = e.target.value;
      load();
    });
    root.querySelector('#inv-sort')?.addEventListener('change', (e) => {
      sortBy = e.target.value;
      load();
    });
    root.querySelector('#inv-low-only')?.addEventListener('change', (e) => {
      lowStockOnly = e.target.checked;
      load();
    });
    root.querySelector('#clear-highlight')?.addEventListener('click', () => {
      highlightedId = null;
      load();
    });
    root.querySelectorAll('[data-highlight]').forEach((btn) =>
      btn.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        const id = Number(btn.dataset.highlight);
        highlightedId = highlightedId === id ? null : id;
        load();
      })
    );
    root.querySelectorAll('[data-buy]').forEach((btn) =>
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        openPurchaseModal(Number(btn.dataset.buy));
      })
    );
    root.querySelectorAll('[data-adjust]').forEach((btn) =>
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        openAdjustModal(Number(btn.dataset.adjust));
      })
    );
    wireHeaderAccountSelector(root, {
      id: 'inv-account-swap',
      onChange: async (val) => {
        defaultInventoryAccountId = val;
        await posApi.settings.set({ default_inventory_account_id: defaultInventoryAccountId });
        const acct = accounts.find((a) => String(a.id) === String(defaultInventoryAccountId));
        toaster.success(`Stock bookkeeping account set to ${acct ? acct.name : 'selected account'}.`);
      },
    });
    root.querySelector('#btn-inv-import')?.addEventListener('click', () => {
      openExcelImportModal({
        title: 'Import Stock / Inventory Products',
        templateFilename: 'inventory-import-template',
        fields: [
          { key: 'name', label: 'Product Name', required: true, aliases: ['product', 'item', 'item name', 'title'], sample: 'Coke 1.5L' },
          { key: 'category', label: 'Category', aliases: ['group', 'type'], sample: 'Beverages' },
          { key: 'unit', label: 'Unit', aliases: ['uom', 'unit of measure'], sample: 'bottles' },
          { key: 'openingQty', label: 'Opening Qty', aliases: ['qty', 'quantity', 'stock', 'current qty'], sample: 100 },
          { key: 'openingCost', label: 'Total Cost (PKR)', aliases: ['cost', 'total cost', 'purchase cost', 'value'], sample: 8000 },
          { key: 'sellingPrice', label: 'Selling Price', aliases: ['price', 'sale price', 'rate'], sample: 120 },
          { key: 'lowStockThreshold', label: 'Low Stock Alert', aliases: ['min stock', 'alert', 'reorder'], sample: 15 },
        ],
        validateRow: (r) => {
          if (!String(r.name || '').trim()) return 'Missing Product Name';
          return null;
        },
        onImportRow: async (r) => {
          await posApi.inventory.create({
            name: String(r.name).trim(),
            category: String(r.category || 'General').trim() || 'General',
            unit: String(r.unit || 'pcs').trim() || 'pcs',
            openingQty: Math.max(0, cleanNumber(r.openingQty, 0)),
            openingCost: Math.max(0, cleanNumber(r.openingCost, 0)),
            sellingPrice: Math.max(0, cleanNumber(r.sellingPrice, 0)),
            lowStockThreshold: Math.max(0, cleanNumber(r.lowStockThreshold, 5)),
          });
        },
        onDone: load,
      });
    });
    root.querySelector('#btn-inv-manage-cats')?.addEventListener('click', () => {
      openManageCategoriesModal({
        title: 'Manage Stock Categories',
        itemNoun: 'products',
        categories,
        countOf: (cat) => items.filter((i) => i.category === cat).length,
        onAdd: (name) => posApi.inventory.addCategory(name),
        onRename: (oldName, newName) => posApi.inventory.renameCategory(oldName, newName),
        onDelete: (cat, opts) => posApi.inventory.deleteCategory(cat, opts),
        onDone: load,
      });
    });
    root.querySelector('#btn-new-item')?.addEventListener('click', openNewItemModal);
    root.querySelector('#btn-record-purchase')?.addEventListener('click', () => openPurchaseModal(items[0]?.id || null));
    root.querySelector('#btn-tab-new-purchase')?.addEventListener('click', () => openPurchaseModal(items[0]?.id || null));
    root.querySelector('#btn-new-supplier')?.addEventListener('click', openNewSupplierModal);
    root.querySelector('#btn-combined-report')?.addEventListener('click', openCombinedReportModal);
    root.querySelectorAll('[data-buy-supplier]').forEach((btn) =>
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        openPurchaseModal(items[0]?.id || null, null, Number(btn.dataset.buySupplier));
      })
    );
    root.querySelectorAll('[data-open-ledger]').forEach((btn) =>
      btn.addEventListener('click', () => openSupplierLedgerModal(Number(btn.dataset.openLedger)))
    );
    root.querySelector('#btn-new-fund')?.addEventListener('click', openNewFundModal);
    root.querySelector('#btn-fund-transfer')?.addEventListener('click', openTransferFundModal);
    root.querySelectorAll('[data-fund-alloc]').forEach((btn) =>
      btn.addEventListener('click', () => openAllocateFundModal(Number(btn.dataset.fundAlloc)))
    );
    root.querySelectorAll('[data-fund-use]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const fId = Number(btn.dataset.fundUse);
        const itemId = btn.dataset.fundItem ? Number(btn.dataset.fundItem) : (items[0]?.id || null);
        openPurchaseModal(itemId, fId);
      })
    );
    root.querySelectorAll('[data-fund-release]').forEach((btn) =>
      btn.addEventListener('click', () => openReleaseFundModal(Number(btn.dataset.fundRelease)))
    );
    root.querySelector('#btn-add-link')?.addEventListener('click', openLinkModal);
    root.querySelectorAll('[data-unlink-menu]').forEach((btn) =>
      btn.addEventListener('click', async () => {
        await posApi.inventory.setMenuLink({
          menuItemId: Number(btn.dataset.unlinkMenu),
          inventoryItemId: Number(btn.dataset.unlinkInv),
          qtyPerSale: 0,
        });
        toaster.success('Link removed.');
        load();
      })
    );
  }

  function openModal(title, bodyHtml, onSubmit, maxWidth = 'max-w-md') {
    const overlay = document.createElement('div');
    overlay.className = 'fixed inset-0 z-50 flex items-center justify-center p-4';
    overlay.innerHTML = `
      <div class="scrim absolute inset-0 bg-black/55 backdrop-blur-sm"></div>
      <form class="relative z-10 flex max-h-[90vh] w-full ${maxWidth} flex-col rounded-2xl border border-border bg-surface p-6 shadow-modal">
        <div class="mb-4 flex items-center justify-between">
          <h3 class="font-display text-lg font-bold text-ink">${esc(title)}</h3>
          <button type="button" class="close-btn rounded-lg p-1 text-ink-muted hover:text-ink"><span class="h-5 w-5 block">${iconMarkup('close')}</span></button>
        </div>
        <div class="flex flex-1 flex-col gap-3 overflow-y-auto pr-1">${bodyHtml}</div>
        <div class="mt-5 flex justify-end gap-2 border-t border-border pt-3">
          <button type="button" class="close-btn rounded-xl border border-border px-4 py-2 text-sm font-medium text-ink-secondary">Cancel</button>
          <button type="submit" class="rounded-xl bg-accent px-4 py-2 text-sm font-bold text-accent-ink hover:bg-accent-hover">Save</button>
        </div>
      </form>
    `;
    document.body.appendChild(overlay);
    const close = () => overlay.remove();
    overlay.querySelector('.scrim').addEventListener('click', close);
    overlay.querySelectorAll('.close-btn').forEach((b) => b.addEventListener('click', close));
    const form = overlay.querySelector('form');
    const submitBtn = form.querySelector('button[type="submit"]');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (submitBtn.disabled) return;
      submitBtn.disabled = true;
      try {
        await onSubmit(new FormData(e.target), overlay);
        close();
        await load();
      } catch (err) {
        toaster.error(err.message);
        submitBtn.disabled = false;
      }
    });
    return overlay;
  }

  function openNewItemModal() {
    const supOpts = suppliers.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('');
    const acctOpts = accounts
      .filter((a) => !a.is_petty)
      .map((a) => `<option value="${a.id}" ${String(a.id) === String(defaultInventoryAccountId) ? 'selected' : ''}>${esc(a.name)} (${money(a.current_balance)})</option>`)
      .join('');
    const ov = openModal(
      'New Inventory Product',
      `
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Product Name</span>
        <input name="name" required placeholder="e.g. Beverage Bottles, Cooking Oil" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
      <div class="grid grid-cols-2 gap-2">
        <div class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Category</span>
          ${renderCategoryPickerHtml({ idPrefix: 'inv-new-cat', categories, value: categories[0] || 'General', placeholder: 'Select category' })}
        </div>
        <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Unit</span>
          <input name="unit" value="pcs" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
      </div>
      <div class="grid grid-cols-2 gap-2">
        <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Selling Price (PKR)</span>
          <input name="sellingPrice" type="number" min="0" step="0.01" value="0" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
        <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Low Stock Alert At</span>
          <input name="lowStockThreshold" type="number" min="0" step="0.01" value="5" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
      </div>
      <div class="grid grid-cols-2 gap-2">
        <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Opening Qty</span>
          <input name="openingQty" type="number" min="0" step="0.01" value="0" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
        <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Opening Total Cost</span>
          <input name="openingCost" type="number" min="0" step="0.01" value="0" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
      </div>
      <div class="grid grid-cols-2 gap-2">
        <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Supplier (Required for Credit/Partial)</span>
          <select name="supplierId" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">
            <option value="">-- Optional --</option>${supOpts}
          </select></label>
        <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Opening Payment</span>
          <select id="new-item-pay-status" name="paymentStatus" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">
            <option value="paid">Paid Now</option>
            <option value="partial">Partial (Some Now, Rest Later)</option>
            <option value="unpaid">On Credit (Pay Later)</option>
          </select></label>
      </div>
      <div id="new-item-partial-wrap" class="hidden grid-cols-2 gap-2">
        <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Paid Now (PKR)</span>
          <input id="new-item-paid-amt" name="paidAmount" type="number" min="0.01" step="0.01" placeholder="0" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
        <div class="flex items-end pb-2 text-xs text-ink-muted">Remaining will be saved to Supplier Khata</div>
      </div>
      <label id="new-item-acct-wrap" class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Pay From Account</span>
        <select name="accountId" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">${acctOpts}</select></label>
      `,
      async (fd) => {
        const paymentStatus = fd.get('paymentStatus') || 'paid';
        await posApi.inventory.create({
          name: fd.get('name'),
          category: fd.get('category'),
          unit: fd.get('unit'),
          sellingPrice: Number(fd.get('sellingPrice') || 0),
          lowStockThreshold: Number(fd.get('lowStockThreshold') || 0),
          openingQty: Number(fd.get('openingQty') || 0),
          openingCost: Number(fd.get('openingCost') || 0),
          supplierId: fd.get('supplierId') ? Number(fd.get('supplierId')) : null,
          paymentStatus,
          paidAmount: paymentStatus === 'partial' ? Number(fd.get('paidAmount') || 0) : null,
          accountId: fd.get('accountId') ? Number(fd.get('accountId')) : (defaultInventoryAccountId || null),
        });
        toaster.success('Inventory product created.');
      }
    );
    const payStatusEl = ov.querySelector('#new-item-pay-status');
    const partialWrap = ov.querySelector('#new-item-partial-wrap');
    const paidInp = ov.querySelector('#new-item-paid-amt');
    const acctWrap = ov.querySelector('#new-item-acct-wrap');
    const syncPayFields = () => {
      const st = payStatusEl.value;
      partialWrap.classList.toggle('hidden', st !== 'partial');
      partialWrap.classList.toggle('grid', st === 'partial');
      if (paidInp) paidInp.required = st === 'partial';
      acctWrap.classList.toggle('hidden', st === 'unpaid');
    };
    payStatusEl.addEventListener('change', syncPayFields);
    syncPayFields();
    wireCategoryPicker(ov, {
      idPrefix: 'inv-new-cat',
      categories,
      placeholder: 'Select category',
      onAdd: (name) => posApi.inventory.addCategory(name),
    });
  }

  function openPurchaseModal(preselectedId, preselectedFundId = null, preselectedSupplierId = null) {
    if (items.length === 0) {
      toaster.error('Create an inventory product first.');
      return;
    }
    const today = new Date().toISOString().slice(0, 10);
    const idempKey = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const funds = reinvestment?.funds || [];
    const preFund = preselectedFundId ? funds.find((f) => Number(f.id) === Number(preselectedFundId)) : null;
    const initialAcctId = String(preFund?.source_account_id || defaultInventoryAccountId || '');
    const acctOpts = accounts
      .filter((a) => !a.is_petty)
      .map((a) => `<option value="${a.id}" ${String(a.id) === initialAcctId ? 'selected' : ''}>${esc(a.name)} (${money(a.current_balance)})</option>`)
      .join('');
    const supOpts = suppliers.map((s) => `<option value="${s.id}" ${Number(s.id) === Number(preselectedSupplierId) ? 'selected' : ''}>${esc(s.name)}</option>`).join('');
    const fundOpts = funds.map((f) => `<option value="${f.id}" ${Number(f.id) === Number(preselectedFundId) ? 'selected' : ''}>${esc(f.name)} (Reserved: ${money(f.balance)})</option>`).join('');
    const itemOptsHtml = (selId) =>
      items.map((i) => `<option value="${i.id}" ${Number(i.id) === Number(selId) ? 'selected' : ''}>${esc(i.name)} (${i.current_qty} ${esc(i.unit)})</option>`).join('');

    const ov = openModal(
      'Record Stock Purchase',
      `
      <div class="grid grid-cols-3 gap-2">
        <label class="col-span-2 text-sm"><span class="mb-1 block font-medium text-ink-secondary">Supplier</span>
          <select name="supplierId" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">
            <option value="">-- Optional (Cash Purchase) --</option>${supOpts}
          </select></label>
        <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Date</span>
          <input name="purchaseDate" type="date" value="${today}" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
      </div>

      <div class="rounded-xl border border-border bg-surface-raised p-3">
        <div class="mb-2 flex items-center justify-between">
          <span class="text-xs font-bold uppercase text-ink-muted">Products in Invoice</span>
          <button type="button" id="pur-add-row" class="rounded-lg bg-accent px-2.5 py-1 text-xs font-bold text-accent-ink hover:bg-accent-hover">+ Add Product</button>
        </div>
        <div id="pur-rows" class="flex flex-col gap-2"></div>
        <div class="mt-2.5 flex items-center justify-between border-t border-border pt-2 text-sm">
          <span class="font-semibold text-ink-secondary">Invoice Total</span>
          <span id="pur-grand-total" class="font-nums text-lg font-bold text-accent">Rs. 0</span>
        </div>
      </div>

      <div class="grid grid-cols-2 gap-2">
        <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Payment Status</span>
          <select name="paymentStatus" id="pur-status" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">
            <option value="paid">Paid (Full)</option>
            <option value="partial">Partially Paid (Kuch payment ho gayi)</option>
            <option value="unpaid">Unpaid / On Credit (Abhi baqi hai)</option>
          </select></label>
        <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Invoice / Ref #</span>
          <input name="invoiceNo" placeholder="Optional" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
      </div>

      <div id="pur-partial-wrap" class="hidden grid-cols-2 gap-2">
        <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Amount Paid Now</span>
          <input name="paidAmount" id="pur-paid-amt" type="number" min="0.01" step="0.01" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
        <div class="rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm">
          <span class="block text-[11px] text-ink-muted">Remaining (Supplier ko dena hai)</span>
          <span id="pur-rem-bal" class="font-nums font-bold text-red-400">Rs. 0</span>
        </div>
      </div>

      <label id="pur-acct-wrap" class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Pay From Account</span>
        <select id="pur-acct-sel" name="accountId" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">${acctOpts}</select></label>
      <div id="pur-bal-warn" class="hidden rounded-xl border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs font-medium text-red-400"></div>

      <label id="pur-due-wrap" class="hidden text-sm"><span class="mb-1 block font-medium text-ink-secondary">Due Date (Optional)</span>
        <input name="dueDate" type="date" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>

      ${
        funds.length > 0
          ? `<label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Use Reinvestment Fund (Optional)</span>
              <select name="fundId" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">
                <option value="">-- Do not use a fund --</option>${fundOpts}
              </select></label>`
          : ''
      }
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Notes</span>
        <input name="notes" placeholder="Optional notes" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
      `,
      async (fd) => {
        const rows = [];
        ov.querySelectorAll('.pur-row').forEach((r) => {
          rows.push({
            inventoryItemId: Number(r.querySelector('.pur-item').value),
            quantity: Number(r.querySelector('.pur-qty').value),
            totalCost: Number(r.querySelector('.pur-total').value),
            sellingPrice: Number(r.querySelector('.pur-sell').value),
          });
        });
        const paymentStatus = fd.get('paymentStatus');
        await posApi.inventory.purchaseBatch({
          supplierId: fd.get('supplierId') ? Number(fd.get('supplierId')) : null,
          purchaseDate: fd.get('purchaseDate'),
          invoiceNo: fd.get('invoiceNo'),
          items: rows,
          paymentStatus,
          paidAmount: paymentStatus === 'partial' ? Number(fd.get('paidAmount')) : null,
          accountId: fd.get('accountId') ? Number(fd.get('accountId')) : null,
          fundId: fd.get('fundId') ? Number(fd.get('fundId')) : null,
          dueDate: fd.get('dueDate') || null,
          notes: fd.get('notes'),
          idempotencyKey: idempKey,
        });
        toaster.success('Purchase recorded and stock updated.');
      },
      'max-w-3xl'
    );

    const rowsBox = ov.querySelector('#pur-rows');
    const grandTotalEl = ov.querySelector('#pur-grand-total');
    const statusEl = ov.querySelector('#pur-status');
    const acctWrap = ov.querySelector('#pur-acct-wrap');
    const acctSel = ov.querySelector('#pur-acct-sel');
    const balWarn = ov.querySelector('#pur-bal-warn');
    const dueWrap = ov.querySelector('#pur-due-wrap');
    const partialWrap = ov.querySelector('#pur-partial-wrap');
    const paidInp = ov.querySelector('#pur-paid-amt');
    const remEl = ov.querySelector('#pur-rem-bal');

    function recalcTotals() {
      let grand = 0;
      rowsBox.querySelectorAll('.pur-row').forEach((r) => {
        grand += Number(r.querySelector('.pur-total').value || 0);
      });
      grand = +grand.toFixed(2);
      grandTotalEl.textContent = money(grand);
      const st = statusEl.value;
      acctWrap.classList.toggle('hidden', st === 'unpaid');
      dueWrap.classList.toggle('hidden', st === 'paid');
      partialWrap.classList.toggle('hidden', st !== 'partial');
      partialWrap.classList.toggle('grid', st === 'partial');
      if (paidInp) paidInp.required = st === 'partial';
      const paidVal = Number(paidInp?.value || 0);
      if (remEl) remEl.textContent = money(Math.max(0, grand - paidVal));
      const cashNow = st === 'unpaid' ? 0 : st === 'partial' ? paidVal : grand;
      const chosenAcct = accounts.find((a) => String(a.id) === String(acctSel?.value));
      const overBal = cashNow > 0 && chosenAcct && cashNow > Number(chosenAcct.current_balance || 0) + 0.001;
      if (balWarn) {
        balWarn.classList.toggle('hidden', !overBal);
        if (overBal) {
          balWarn.textContent = `Warning: "${chosenAcct.name}" only has ${money(chosenAcct.current_balance)}. Add Cash In, pick Bank, or use Partial / On Credit.`;
        }
      }
    }
    acctSel?.addEventListener('change', recalcTotals);

    function addRow(defaultItemId) {
      const initItem = items.find((i) => Number(i.id) === Number(defaultItemId)) || items[0];
      const initSell = Number(initItem?.selling_price || 0);
      const div = document.createElement('div');
      div.className = 'pur-row rounded-lg border border-border/60 bg-surface/50 p-2 space-y-1.5';
      div.innerHTML = `
        <div class="grid grid-cols-12 items-end gap-2">
          <label class="col-span-4 text-xs"><span class="mb-0.5 block text-ink-muted">Product</span>
            <select class="pur-item w-full rounded-lg border border-border bg-surface px-2 py-1.5 text-xs text-ink">${itemOptsHtml(defaultItemId)}</select></label>
          <label class="col-span-2 text-xs"><span class="mb-0.5 block text-ink-muted">Qty</span>
            <input type="number" min="0.01" step="0.01" value="1" required class="pur-qty w-full rounded-lg border border-border bg-surface px-2 py-1.5 text-xs text-ink" /></label>
          <label class="col-span-2 text-xs"><span class="mb-0.5 block text-ink-muted">Unit Cost</span>
            <input type="number" min="0" step="0.01" value="0" class="pur-unit w-full rounded-lg border border-border bg-surface px-2 py-1.5 text-xs text-ink" /></label>
          <label class="col-span-2 text-xs"><span class="mb-0.5 block text-ink-muted">Total Cost</span>
            <input type="number" min="0" step="0.01" value="0" required class="pur-total w-full rounded-lg border border-border bg-surface px-2 py-1.5 text-xs text-ink" /></label>
          <label class="col-span-1 text-xs"><span class="mb-0.5 block text-ink-muted">Sell/Unit</span>
            <input type="number" min="0" step="0.01" value="${initSell}" class="pur-sell w-full rounded-lg border border-border bg-surface px-2 py-1.5 text-xs text-ink" /></label>
          <button type="button" class="pur-remove col-span-1 rounded-lg border border-border py-1.5 text-xs text-ink-muted hover:border-red-500 hover:text-red-400">✕</button>
        </div>
        <div class="flex items-center justify-between text-[11px] px-0.5">
          <span class="text-ink-muted">Real Profit Check (Sell Price minus Unit Cost)</span>
          <span class="pur-profit font-nums font-bold text-ink-secondary">Profit: ${money(initSell)} / unit</span>
        </div>`;
      const itemEl = div.querySelector('.pur-item');
      const qtyEl = div.querySelector('.pur-qty');
      const unitEl = div.querySelector('.pur-unit');
      const totEl = div.querySelector('.pur-total');
      const sellEl = div.querySelector('.pur-sell');
      const profitEl = div.querySelector('.pur-profit');

      function updateProfit() {
        const q = Number(qtyEl.value || 0);
        const unitCost = Number(unitEl.value || 0);
        const sell = Number(sellEl.value || 0);
        const perUnit = +(sell - unitCost).toFixed(2);
        const totalProfit = +(perUnit * q).toFixed(2);
        profitEl.textContent = `Profit: ${money(perUnit)} / unit · Total: ${money(totalProfit)}`;
        profitEl.className = `pur-profit font-nums font-bold ${perUnit > 0 ? 'text-emerald-400' : perUnit < 0 ? 'text-red-400' : 'text-ink-secondary'}`;
      }

      itemEl.addEventListener('change', () => {
        const chosen = items.find((i) => Number(i.id) === Number(itemEl.value));
        if (chosen) sellEl.value = Number(chosen.selling_price || 0);
        updateProfit();
      });
      qtyEl.addEventListener('input', () => {
        totEl.value = +(Number(qtyEl.value || 0) * Number(unitEl.value || 0)).toFixed(2);
        updateProfit();
        recalcTotals();
      });
      unitEl.addEventListener('input', () => {
        totEl.value = +(Number(qtyEl.value || 0) * Number(unitEl.value || 0)).toFixed(2);
        updateProfit();
        recalcTotals();
      });
      totEl.addEventListener('input', () => {
        const q = Number(qtyEl.value || 0);
        if (q > 0) unitEl.value = +(Number(totEl.value || 0) / q).toFixed(2);
        updateProfit();
        recalcTotals();
      });
      sellEl.addEventListener('input', updateProfit);
      updateProfit();
      div.querySelector('.pur-remove').addEventListener('click', () => {
        if (rowsBox.querySelectorAll('.pur-row').length > 1) {
          div.remove();
          recalcTotals();
        }
      });
      rowsBox.appendChild(div);
    }

    addRow(preselectedId || items[0]?.id);
    ov.querySelector('#pur-add-row').addEventListener('click', () => addRow(items[0]?.id));
    statusEl.addEventListener('change', recalcTotals);
    paidInp?.addEventListener('input', recalcTotals);
    recalcTotals();
  }

  async function openCombinedReportModal() {
    const today = new Date().toISOString().slice(0, 10);
    const monthAgo = new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10);
    const overlay = document.createElement('div');
    overlay.className = 'fixed inset-0 z-50 flex items-center justify-center p-4';
    overlay.innerHTML = `
      <div class="scrim absolute inset-0 bg-black/60 backdrop-blur-sm"></div>
      <div class="relative max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-border bg-surface p-6 shadow-modal">
        <div class="mb-4 flex items-center justify-between">
          <div>
            <h3 class="font-display text-lg font-bold text-ink">Combined Report</h3>
            <p class="text-xs text-ink-secondary">Purchases, supplier dues, expenses, and sales in one place</p>
          </div>
          <button type="button" class="close-btn rounded-lg p-1 text-ink-muted hover:text-ink"><span class="block h-5 w-5">${iconMarkup('close')}</span></button>
        </div>

        <div class="mb-4 flex flex-wrap items-end justify-between gap-3 rounded-xl border border-border bg-surface-raised p-3">
          <div class="flex flex-wrap items-center gap-2">
            <label class="text-xs"><span class="mb-1 block text-ink-muted">From</span>
              <input id="cr-from" type="date" value="${monthAgo}" class="rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs text-ink" /></label>
            <label class="text-xs"><span class="mb-1 block text-ink-muted">To</span>
              <input id="cr-to" type="date" value="${today}" class="rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs text-ink" /></label>
            <button type="button" id="cr-refresh" class="mt-4 rounded-lg bg-accent px-3 py-1.5 text-xs font-bold text-accent-ink hover:bg-accent-hover">Load</button>
          </div>
          <div class="flex gap-2">
            <button type="button" id="cr-export-csv" class="rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-semibold text-ink-secondary hover:border-accent hover:text-accent">Export CSV</button>
            <button type="button" id="cr-print" class="rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-semibold text-ink-secondary hover:border-accent hover:text-accent">Print</button>
          </div>
        </div>

        <div id="cr-body" class="space-y-4">
          <p class="py-6 text-center text-xs text-ink-muted">Loading report...</p>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    const close = () => overlay.remove();
    overlay.querySelector('.scrim').addEventListener('click', close);
    overlay.querySelectorAll('.close-btn').forEach((b) => b.addEventListener('click', close));

    let lastRows = [];
    async function refreshReport() {
      const from = overlay.querySelector('#cr-from')?.value || monthAgo;
      const to = overlay.querySelector('#cr-to')?.value || today;
      const pnl = await posApi.reports.getProfitAndLoss({ startDate: `${from} 00:00:00`, endDate: `${to} 23:59:59` });
      const filteredPurchases = purchases.filter((p) => {
        const d = String(p.purchase_date || p.created_at || '').slice(0, 10);
        return d >= from && d <= to;
      });
      const purchaseTotal = +filteredPurchases.reduce((s, p) => s + Number(p.total_cost || 0), 0).toFixed(2);
      const totalDues = +suppliers.reduce((s, sup) => s + Number(sup.outstanding_balance || 0), 0).toFixed(2);
      lastRows = filteredPurchases;

      overlay.querySelector('#cr-body').innerHTML = `
        <div class="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div class="rounded-xl border border-border bg-surface-raised p-3"><p class="text-[11px] uppercase text-ink-muted">Sales</p><p class="mt-1 font-nums text-base font-bold text-ink">${money(pnl.netRevenue)}</p></div>
          <div class="rounded-xl border border-border bg-surface-raised p-3"><p class="text-[11px] uppercase text-ink-muted">Purchases</p><p class="mt-1 font-nums text-base font-bold text-accent">${money(purchaseTotal)}</p></div>
          <div class="rounded-xl border border-border bg-surface-raised p-3"><p class="text-[11px] uppercase text-ink-muted">Expenses</p><p class="mt-1 font-nums text-base font-bold text-red-400">${money(pnl.totalExpenses)}</p></div>
          <div class="rounded-xl border border-border bg-surface-raised p-3"><p class="text-[11px] uppercase text-ink-muted">Supplier Dues</p><p class="mt-1 font-nums text-base font-bold text-red-400">${money(totalDues)}</p></div>
        </div>
        <div class="overflow-x-auto rounded-xl border border-border">
          <table class="w-full text-left text-xs">
            <thead class="border-b border-border bg-surface-raised uppercase text-ink-muted">
              <tr><th class="px-3 py-2">Date</th><th class="px-3 py-2">Product</th><th class="px-3 py-2">Supplier</th><th class="px-3 py-2 text-right">Qty</th><th class="px-3 py-2 text-right">Total</th><th class="px-3 py-2">Status</th></tr>
            </thead>
            <tbody class="divide-y divide-border">
              ${filteredPurchases.length === 0
                ? '<tr><td colspan="6" class="px-3 py-6 text-center text-ink-muted">No purchases in this date range.</td></tr>'
                : filteredPurchases.map((p) => `<tr><td class="px-3 py-2 text-ink-secondary">${esc(String(p.purchase_date || p.created_at).slice(0, 10))}</td><td class="px-3 py-2 font-medium text-ink">${esc(p.item_name)}</td><td class="px-3 py-2 text-ink-secondary">${esc(p.supplier_name || '—')}</td><td class="px-3 py-2 text-right font-nums">${p.quantity}</td><td class="px-3 py-2 text-right font-nums font-semibold">${money(p.total_cost)}</td><td class="px-3 py-2">${esc(p.payment_status || 'PAID')}</td></tr>`).join('')}
            </tbody>
          </table>
        </div>`;
    }

    overlay.querySelector('#cr-refresh')?.addEventListener('click', () => refreshReport().catch((err) => toaster.error(err.message)));
    overlay.querySelector('#cr-print')?.addEventListener('click', () => window.print());
    overlay.querySelector('#cr-export-csv')?.addEventListener('click', () => {
      const header = 'Date,Product,Supplier,Qty,Total,Status\n';
      const csv = header + lastRows.map((p) => [
        String(p.purchase_date || p.created_at).slice(0, 10),
        `"${String(p.item_name || '').replace(/"/g, '""')}"`,
        `"${String(p.supplier_name || '').replace(/"/g, '""')}"`,
        p.quantity,
        p.total_cost,
        p.payment_status || 'PAID',
      ].join(',')).join('\n');
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `combined-report-${today}.csv`;
      a.click();
      URL.revokeObjectURL(a.href);
      toaster.success('Report exported.');
    });

    await refreshReport();
  }

  function openNewSupplierModal() {
    openModal(
      'New Supplier',
      `
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Supplier Name</span>
        <input name="name" required placeholder="e.g. Metro Cash & Carry" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Phone</span>
        <input name="phone" placeholder="03XX-XXXXXXX" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Notes</span>
        <input name="notes" placeholder="Optional details" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
      `,
      async (fd) => {
        await posApi.suppliers.create({ name: fd.get('name'), phone: fd.get('phone'), notes: fd.get('notes') });
        toaster.success('Supplier added.');
      }
    );
  }

  async function openSupplierLedgerModal(supplierId) {
    let ledger;
    try {
      ledger = await posApi.suppliers.getLedger(supplierId);
    } catch (err) {
      toaster.error(err.message);
      return;
    }
    const { supplier, totalPurchases, totalPayments, outstandingBalance, advanceBalance, payables, purchases: supPurchases, payments, returns } = ledger;
    const openPayables = payables.filter((p) => p.status !== 'PAID');

    const overlay = document.createElement('div');
    overlay.className = 'fixed inset-0 z-50 flex items-center justify-center p-4';
    overlay.innerHTML = `
      <div class="scrim fixed inset-0 bg-black/60 backdrop-blur-sm"></div>
      <div class="relative z-10 flex max-h-[88vh] w-full max-w-4xl flex-col rounded-2xl border border-border bg-surface p-6 shadow-modal">
        <div class="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
          <div>
            <h3 class="font-display text-lg font-bold text-ink">Supplier Ledger: ${esc(supplier.name)}</h3>
            <p class="text-xs text-ink-secondary">${esc(supplier.phone || 'No phone')} ${supplier.notes ? `• ${esc(supplier.notes)}` : ''}</p>
          </div>
          <div class="flex flex-wrap gap-2">
            <button type="button" id="sup-adv-btn" class="rounded-xl border border-border bg-surface-raised px-3 py-1.5 text-xs font-semibold text-ink-secondary hover:border-accent hover:text-accent">+ Advance</button>
            <button type="button" id="sup-ret-btn" class="rounded-xl border border-border bg-surface-raised px-3 py-1.5 text-xs font-semibold text-ink-secondary hover:border-accent hover:text-accent">Return Stock</button>
            <button type="button" class="close-btn rounded-lg p-1 text-ink-muted hover:text-ink">${iconMarkup('close')}</button>
          </div>
        </div>

        <div class="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div class="rounded-xl border border-border bg-surface-raised p-3"><p class="text-[11px] uppercase text-ink-muted">Total Purchases</p><p class="font-nums text-base font-bold text-ink">${money(totalPurchases)}</p></div>
          <div class="rounded-xl border border-border bg-surface-raised p-3"><p class="text-[11px] uppercase text-ink-muted">Total Paid</p><p class="font-nums text-base font-bold text-emerald-400">${money(totalPayments)}</p></div>
          <div class="rounded-xl border border-border bg-surface-raised p-3"><p class="text-[11px] uppercase text-ink-muted">Outstanding (Dena hai)</p><p class="font-nums text-base font-bold ${outstandingBalance > 0 ? 'text-red-400' : 'text-ink'}">${money(outstandingBalance)}</p></div>
          <div class="rounded-xl border border-border bg-surface-raised p-3"><p class="text-[11px] uppercase text-ink-muted">Advance Balance</p><p class="font-nums text-base font-bold text-accent">${money(advanceBalance)}</p></div>
        </div>

        <div class="flex flex-1 flex-col gap-4 overflow-y-auto pr-1">
          <div class="rounded-xl border border-border bg-surface-raised p-3.5">
            <h4 class="mb-2 text-xs font-bold uppercase text-ink-muted">Open Bills &amp; Due Dates (${openPayables.length})</h4>
            ${
              openPayables.length === 0
                ? '<p class="text-xs text-ink-muted">No unpaid supplier bills.</p>'
                : `<table class="w-full text-left text-xs">
                    <thead class="border-b border-border text-ink-muted"><tr><th class="py-1.5">Item / Notes</th><th class="py-1.5">Due Date</th><th class="py-1.5 text-right">Total</th><th class="py-1.5 text-right">Remaining</th><th class="py-1.5 text-right">Action</th></tr></thead>
                    <tbody class="divide-y divide-border">
                      ${openPayables
                        .map(
                          (p) => `
                        <tr>
                          <td class="py-1.5 font-medium text-ink">${esc(p.item_name || p.notes || `Bill #${p.id}`)}</td>
                          <td class="py-1.5 text-ink-secondary">${esc(p.due_date || '—')}</td>
                          <td class="py-1.5 text-right font-nums">${money(p.total_amount)}</td>
                          <td class="py-1.5 text-right font-nums font-bold text-red-400">${money(p.remaining_amount)}</td>
                          <td class="py-1.5 text-right"><button type="button" data-pay-payable="${p.id}" data-rem="${p.remaining_amount}" class="rounded-lg bg-accent px-2.5 py-1 text-xs font-bold text-accent-ink">Record Payment</button></td>
                        </tr>`
                        )
                        .join('')}
                    </tbody>
                  </table>`
            }
          </div>

          <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div class="rounded-xl border border-border bg-surface-raised p-3.5">
              <h4 class="mb-2 text-xs font-bold uppercase text-ink-muted">Purchase History (${supPurchases.length})</h4>
              <div class="max-h-40 overflow-y-auto text-xs">
                ${supPurchases.length === 0 ? '<p class="text-ink-muted">None</p>' : supPurchases.map((pr) => `<div class="flex justify-between border-b border-border py-1"><span>${esc(pr.item_name)} (${pr.quantity} ${esc(pr.unit)})</span><strong class="font-nums">${money(pr.total_cost)}</strong></div>`).join('')}
              </div>
            </div>
            <div class="rounded-xl border border-border bg-surface-raised p-3.5">
              <h4 class="mb-2 text-xs font-bold uppercase text-ink-muted">Payments &amp; Returns (${payments.length + returns.length})</h4>
              <div class="max-h-40 overflow-y-auto text-xs">
                ${payments.map((pm) => `<div class="flex justify-between border-b border-border py-1"><span>Paid (${esc(pm.account_name)})</span><strong class="font-nums text-emerald-400">${money(pm.amount)}</strong></div>`).join('')}
                ${returns.map((rt) => `<div class="flex justify-between border-b border-border py-1"><span>Returned ${rt.quantity} ${esc(rt.item_name)}</span><strong class="font-nums text-amber-400">${money(rt.refund_amount)}</strong></div>`).join('')}
              </div>
            </div>
          </div>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    const close = () => overlay.remove();
    overlay.querySelector('.scrim').addEventListener('click', close);
    overlay.querySelectorAll('.close-btn').forEach((b) => b.addEventListener('click', close));

    const acctOpts = accounts
      .filter((a) => !a.is_petty)
      .map((a) => `<option value="${a.id}" ${String(a.id) === String(defaultInventoryAccountId) ? 'selected' : ''}>${esc(a.name)} (${money(a.current_balance)})</option>`)
      .join('');

    overlay.querySelectorAll('[data-pay-payable]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const payableId = Number(btn.dataset.payPayable);
        const rem = Number(btn.dataset.rem);
        openModal(
          `Pay Supplier: ${supplier.name}`,
          `
          <p class="text-xs text-ink-secondary">Remaining due: <strong class="text-red-400">${money(rem)}</strong>. Reduces supplier payable and account balance without creating a duplicate expense.</p>
          <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Pay From Account</span>
            <select name="accountId" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">${acctOpts}</select></label>
          <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Amount (PKR)</span>
            <input name="amount" type="number" min="0.01" max="${rem}" step="0.01" value="${rem}" required class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
          <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Notes</span>
            <input name="notes" placeholder="Optional reference" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
          `,
          async (fd) => {
            await posApi.payables.pay({
              payableId,
              accountId: Number(fd.get('accountId')),
              amount: Number(fd.get('amount')),
              notes: fd.get('notes'),
            });
            toaster.success('Supplier payment recorded.');
            close();
            await openSupplierLedgerModal(supplierId);
          }
        );
      })
    );

    overlay.querySelector('#sup-adv-btn')?.addEventListener('click', () => {
      openModal(
        `Record Advance: ${supplier.name}`,
        `
        <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Pay From Account</span>
          <select name="accountId" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">${acctOpts}</select></label>
        <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Advance Amount (PKR)</span>
          <input name="amount" type="number" min="0.01" step="0.01" required class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
        <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Notes</span>
          <input name="notes" placeholder="Advance note" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
        `,
        async (fd) => {
          await posApi.suppliers.recordAdvance({
            supplierId,
            accountId: Number(fd.get('accountId')),
            amount: Number(fd.get('amount')),
            notes: fd.get('notes'),
          });
          toaster.success('Supplier advance recorded.');
          close();
          await openSupplierLedgerModal(supplierId);
        }
      );
    });

    overlay.querySelector('#sup-ret-btn')?.addEventListener('click', () => {
      const itemOpts = items.map((i) => `<option value="${i.id}">${esc(i.name)} (${i.current_qty} ${esc(i.unit)})</option>`).join('');
      openModal(
        `Return Stock to ${supplier.name}`,
        `
        <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Product</span>
          <select name="inventoryItemId" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">${itemOpts}</select></label>
        <div class="grid grid-cols-2 gap-2">
          <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Return Qty</span>
            <input name="quantity" type="number" min="0.01" step="0.01" required class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
          <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Credit / Refund (PKR)</span>
            <input name="refundAmount" type="number" min="0" step="0.01" value="0" required class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
        </div>
        <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Settlement Mode</span>
          <select name="refundMode" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">
            <option value="payable">Reduce Supplier Payable</option>
            <option value="cash">Cash / Bank Refund Received</option>
            <option value="advance">Keep as Supplier Advance</option>
          </select></label>
        <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Refund Account (if cash refund)</span>
          <select name="accountId" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">${acctOpts}</select></label>
        <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Notes</span>
          <input name="notes" placeholder="Reason for return" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
        `,
        async (fd) => {
          await posApi.suppliers.returnStock({
            supplierId,
            inventoryItemId: Number(fd.get('inventoryItemId')),
            quantity: Number(fd.get('quantity')),
            refundAmount: Number(fd.get('refundAmount')),
            refundMode: fd.get('refundMode'),
            accountId: Number(fd.get('accountId')),
            notes: fd.get('notes'),
          });
          toaster.success('Stock return recorded.');
          close();
          await openSupplierLedgerModal(supplierId);
        }
      );
    });
  }

  function openNewFundModal() {
    const itemOpts = items.map((i) => `<option value="${i.id}">${esc(i.name)}</option>`).join('');
    openModal(
      'New Reinvestment Fund',
      `
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Fund Name</span>
        <input name="name" required placeholder="e.g. Coke Reinvestment Fund" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Linked Product (Optional)</span>
        <select name="inventoryItemId" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">
          <option value="">-- Any / Category Fund --</option>${itemOpts}
        </select></label>
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Target Amount (PKR)</span>
        <input name="targetAmount" type="number" min="0" step="0.01" value="0" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
      `,
      async (fd) => {
        await posApi.inventory.createFund({
          name: fd.get('name'),
          inventoryItemId: fd.get('inventoryItemId') ? Number(fd.get('inventoryItemId')) : null,
          targetAmount: Number(fd.get('targetAmount') || 0),
        });
        toaster.success('Reinvestment fund created.');
      }
    );
  }

  function openAllocateFundModal(fundId) {
    const idempotencyKey = `alloc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const fund = (reinvestment?.funds || []).find((f) => Number(f.id) === Number(fundId));
    const reservedMap = reinvestment?.reservedByAccount || {};
    const nonPetty = accounts.filter((a) => !a.is_petty);
    const defaultAcct = String(fund?.source_account_id || defaultInventoryAccountId || nonPetty[0]?.id || '');
    const acctFree = (a) => Math.max(0, +(Number(a.current_balance || 0) - Number(reservedMap[a.id] || 0)).toFixed(2));
    const acctOpts = nonPetty
      .map((a) => `<option value="${a.id}" data-free="${acctFree(a)}" ${String(a.id) === defaultAcct ? 'selected' : ''}>${esc(a.name)} (Free: ${money(acctFree(a))})</option>`)
      .join('');

    const ov = openModal(
      'Add Money to Budget',
      `
      <p class="text-xs text-ink-secondary">Sets aside money from your chosen account for stock. You cannot add more than your Free Cash.</p>
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Take From Account</span>
        <select id="alloc-acct" name="accountId" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">${acctOpts}</select></label>
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Amount (PKR)</span>
        <input id="alloc-amt" name="amount" type="number" min="0.01" step="0.01" required class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
      <div id="alloc-warn" class="hidden rounded-xl border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs font-medium text-red-400"></div>
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Notes</span>
        <input name="notes" placeholder="e.g. From today's Coke sales" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
      `,
      async (fd) => {
        const acctId = fd.get('accountId') ? Number(fd.get('accountId')) : null;
        await posApi.inventory.allocateFund({
          fundId,
          amount: Number(fd.get('amount')),
          accountId: acctId,
          notes: fd.get('notes'),
          idempotencyKey,
        });
        toaster.success('Money set aside in budget.');
      }
    );
    const acctEl = ov.querySelector('#alloc-acct');
    const amtEl = ov.querySelector('#alloc-amt');
    const warnEl = ov.querySelector('#alloc-warn');
    const submitBtn = ov.querySelector('button[type="submit"]');
    const syncAlloc = () => {
      const opt = acctEl?.selectedOptions?.[0];
      const free = Number(opt?.dataset?.free || 0);
      const val = Number(amtEl?.value || 0);
      const over = val > free + 0.001;
      warnEl.classList.toggle('hidden', !over);
      if (over) {
        warnEl.textContent = `Not enough free money in this account (Free: ${money(free)}). Add Cash In first or pick another account.`;
      }
      if (submitBtn) submitBtn.disabled = over;
    };
    acctEl?.addEventListener('change', syncAlloc);
    amtEl?.addEventListener('input', syncAlloc);
    syncAlloc();
  }

  function openReleaseFundModal(fundId) {
    const idempotencyKey = `rel_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    openModal(
      'Release Fund Back to Available Cash',
      `
      <p class="text-xs text-ink-secondary">Unreserves money so it is available for other business use. Does not create income or expense.</p>
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Amount (PKR)</span>
        <input name="amount" type="number" min="0.01" step="0.01" required class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Notes</span>
        <input name="notes" placeholder="Optional note" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
      `,
      async (fd) => {
        await posApi.inventory.releaseFund({ fundId, amount: Number(fd.get('amount')), notes: fd.get('notes'), idempotencyKey });
        toaster.success('Funds released back to available.');
      }
    );
  }

  function openTransferFundModal() {
    const idempotencyKey = `xfer_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const funds = reinvestment?.funds || [];
    const opts = funds.map((f) => `<option value="${f.id}">${esc(f.name)} (${money(f.balance)})</option>`).join('');
    openModal(
      'Transfer Between Reinvestment Funds',
      `
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">From Fund</span>
        <select name="fromFundId" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">${opts}</select></label>
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">To Fund</span>
        <select name="toFundId" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">${opts}</select></label>
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Amount (PKR)</span>
        <input name="amount" type="number" min="0.01" step="0.01" required class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Notes</span>
        <input name="notes" placeholder="Optional note" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
      `,
      async (fd) => {
        await posApi.inventory.transferFunds({
          fromFundId: Number(fd.get('fromFundId')),
          toFundId: Number(fd.get('toFundId')),
          amount: Number(fd.get('amount')),
          notes: fd.get('notes'),
          idempotencyKey,
        });
        toaster.success('Fund transfer completed.');
      }
    );
  }

  function openAdjustModal(itemId) {
    const it = items.find((i) => i.id === itemId);
    if (!it) return;
    openModal(
      `Adjust Stock: ${it.name}`,
      `
      <p class="text-xs text-ink-secondary">Current stock: <strong>${it.current_qty} ${esc(it.unit)}</strong>. Enter positive to add or negative to subtract (waste/spoilage).</p>
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Quantity Change</span>
        <input name="qtyChange" type="number" step="0.01" required placeholder="-2 or +5" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Type</span>
        <select name="movementType" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">
          <option value="adjustment">Manual Adjustment</option>
          <option value="waste">Waste / Spoilage</option>
        </select></label>
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Reason / Notes</span>
        <input name="notes" placeholder="Reason for adjustment" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
      `,
      async (fd) => {
        await posApi.inventory.adjust({
          inventoryItemId: itemId,
          qtyChange: Number(fd.get('qtyChange')),
          movementType: fd.get('movementType'),
          notes: fd.get('notes'),
        });
        toaster.success('Stock adjusted.');
      }
    );
  }

  function openLinkModal() {
    if (menuItems.length === 0 || items.length === 0) {
      toaster.error('Need both menu items and inventory products first.');
      return;
    }
    const buildMenuOpts = (q = '') => {
      const term = q.trim().toLowerCase();
      const filtered = term ? menuItems.filter((m) => m.name.toLowerCase().includes(term) || (m.category || '').toLowerCase().includes(term)) : menuItems;
      return filtered.length === 0
        ? '<option value="">-- No matching menu item --</option>'
        : filtered.map((m) => `<option value="${m.id}">${esc(m.name)} (${esc(m.category)}) — ${money(m.price)}</option>`).join('');
    };
    const buildInvOpts = (q = '') => {
      const term = q.trim().toLowerCase();
      const filtered = term ? items.filter((i) => i.name.toLowerCase().includes(term) || (i.category || '').toLowerCase().includes(term)) : items;
      return filtered.length === 0
        ? '<option value="">-- No matching stock item --</option>'
        : filtered.map((i) => `<option value="${i.id}">${esc(i.name)} (${esc(i.unit)}) — Cost ${money(i.avg_cost || 0)}</option>`).join('');
    };

    const ov = openModal(
      'Link Menu Item to Stock',
      `
      <div class="space-y-1.5">
        <span class="block text-sm font-medium text-ink-secondary">Menu Item</span>
        ${searchBarHtml({ placeholder: 'Search menu item...', id: 'link-menu-search' })}
        <select name="menuItemId" id="link-menu-sel" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">${buildMenuOpts()}</select>
      </div>
      <div class="space-y-1.5">
        <span class="block text-sm font-medium text-ink-secondary">Stock Item</span>
        ${searchBarHtml({ placeholder: 'Search stock item...', id: 'link-inv-search' })}
        <select name="inventoryItemId" id="link-inv-sel" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">${buildInvOpts()}</select>
      </div>
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Qty Used Per 1 Sale</span>
        <input name="qtyPerSale" id="link-qty-inp" type="number" min="0.01" step="0.01" value="1" required class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
      <div id="link-price-check" class="rounded-xl border border-border bg-surface-raised p-3 text-xs"></div>
      `,
      async (fd) => {
        const menuItemId = Number(fd.get('menuItemId'));
        const inventoryItemId = Number(fd.get('inventoryItemId'));
        const qtyPerSale = Number(fd.get('qtyPerSale'));
        if (!menuItemId || !inventoryItemId) throw new Error('Select both a menu item and a stock item.');

        const mItem = menuItems.find((m) => Number(m.id) === menuItemId);
        const iItem = items.find((i) => Number(i.id) === inventoryItemId);
        if (mItem && iItem) {
          const stockCost = +(qtyPerSale * Number(iItem.avg_cost || 0)).toFixed(2);
          const stockSell = +(qtyPerSale * Number(iItem.selling_price || 0)).toFixed(2);
          const comparePrice = Math.max(stockCost, stockSell);
          if (comparePrice > 0 && Number(mItem.price) < comparePrice - 0.01) {
            const diff = +(comparePrice - Number(mItem.price)).toFixed(2);
            const ok = await confirmAction({
              title: 'Menu Price Is Too Low (Loss Alert)',
              message:
                `Menu price of "${mItem.name}" is ${money(mItem.price)}, while stock ${stockSell > stockCost ? 'price' : 'cost'} is ${money(comparePrice)} (${money(diff)} loss on every sale).\n\n` +
                `Update menu price to ${money(comparePrice)} and link?`,
              confirmLabel: 'Update Price & Link',
            });
            if (!ok) {
              throw new Error('Link cancelled. Please fix the menu price first.');
            }
            await posApi.items.update(mItem.id, { price: comparePrice });
            toaster.success(`Updated "${mItem.name}" price to ${money(comparePrice)}.`);
          }
        }

        await posApi.inventory.setMenuLink({
          menuItemId,
          inventoryItemId,
          qtyPerSale,
        });
        toaster.success('Menu link saved.');
      }
    );

    const menuSel = ov.querySelector('#link-menu-sel');
    const invSel = ov.querySelector('#link-inv-sel');
    const qtyInp = ov.querySelector('#link-qty-inp');
    const checkBox = ov.querySelector('#link-price-check');

    function syncPriceCheck() {
      const mItem = menuItems.find((m) => Number(m.id) === Number(menuSel?.value));
      const iItem = items.find((i) => Number(i.id) === Number(invSel?.value));
      const qty = Math.max(0.01, Number(qtyInp?.value || 1));
      if (!mItem || !iItem || !checkBox) return;
      const stockCost = +(qty * Number(iItem.avg_cost || 0)).toFixed(2);
      const stockSell = +(qty * Number(iItem.selling_price || 0)).toFixed(2);
      const comparePrice = Math.max(stockCost, stockSell);
      if (comparePrice > 0 && Number(mItem.price) < comparePrice - 0.01) {
        const loss = +(comparePrice - Number(mItem.price)).toFixed(2);
        checkBox.className = 'rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-400';
        checkBox.innerHTML = `<strong>Loss Alert:</strong> Menu price is <strong>${money(mItem.price)}</strong>, but stock is <strong>${money(comparePrice)}</strong> (${money(loss)} loss per sale).`;
      } else {
        const profit = +(Number(mItem.price) - stockCost).toFixed(2);
        checkBox.className = 'rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-400';
        checkBox.innerHTML = `<strong>Price OK:</strong> Menu ${money(mItem.price)} · Stock Cost ${money(stockCost)} · Profit <strong>${money(profit)}</strong>`;
      }
    }

    ov.querySelector('#link-menu-search')?.addEventListener('input', (e) => {
      if (menuSel) menuSel.innerHTML = buildMenuOpts(e.target.value);
      syncPriceCheck();
    });
    ov.querySelector('#link-inv-search')?.addEventListener('input', (e) => {
      if (invSel) invSel.innerHTML = buildInvOpts(e.target.value);
      syncPriceCheck();
    });
    menuSel?.addEventListener('change', syncPriceCheck);
    invSel?.addEventListener('change', syncPriceCheck);
    qtyInp?.addEventListener('input', syncPriceCheck);
    syncPriceCheck();
  }

  load().catch((err) => toaster.error(err.message));
  return root;
}
