'use strict';

import { posApi } from '../shell/posApi.js';
import { iconMarkup } from '../shell/icons.js';
import { attachRippleAll } from '../shell/ripple.js';
import { toaster } from '../shell/toast.js';
import { confirmAction } from '../shell/confirmDialog.js';
import { renderCategorySidebar } from '../shell/categorySidebar.js';
import { renderHeaderAccountSelector, wireHeaderAccountSelector } from './shared/accountSelector.js';
import { renderCategoryPickerHtml, wireCategoryPicker, openManageCategoriesModal } from './shared/categoryManager.js';
import { openExcelImportModal, cleanNumber, cleanDate } from './shared/excelImport.js';
import { paginateArray, renderPaginationBarHtml, wirePaginationBar } from './shared/pagination.js';
import { renderBentoStatCard } from './shared/bentoCard.js';
import { formatPkr } from './shared/pkrFormat.js';
import { renderRowMenuHtml, wireRowMenus } from './shared/rowMenu.js';

function money(n) {
  return formatPkr(n);
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function getCashInHandAccount(accounts) {
  return accounts.find((a) => !a.is_petty && a.is_default) || accounts.find((a) => !a.is_petty) || accounts[0] || null;
}

function getRemaining(e) {
  return Math.max(0, +(Number(e.amount || 0) - Number(e.paid_amount ?? (e.payment_mode === 'credit' ? 0 : e.amount))).toFixed(2));
}

function getPayStatus(e) {
  if (e.payment_status) return e.payment_status;
  return e.payment_mode === 'credit' ? 'UNPAID' : 'PAID';
}

export function renderExpenses() {
  const root = document.createElement('div');
  root.className = 'flex h-full w-full flex-col overflow-hidden bg-surface';

  let activeTab = 'expenses'; // 'expenses' | 'credit' | 'staff'
  let expenses = [];
  let categories = [];
  let accounts = [];
  let staff = [];
  let staffMonth = new Date().toISOString().slice(0, 7);
  let defaultExpenseAccountId = '';

  let filterCat = 'All';
  let filterAcct = '';
  let search = '';
  let includeReversed = false;
  let page = 1;
  let pageSize = 50;

  async function load() {
    let settingsMap = {};
    [expenses, categories, accounts, settingsMap, staff] = await Promise.all([
      posApi.expenses.list({ category: filterCat, accountId: filterAcct || null, search, includeReversed }),
      posApi.expenses.listCategories(),
      posApi.accounts.list(),
      posApi.settings.getAll(),
      posApi.expenses.listStaff(staffMonth),
    ]);
    const cashInHand = getCashInHandAccount(accounts);
    const savedId = settingsMap?.default_expense_account_id;
    const savedExists = savedId && accounts.some((a) => String(a.id) === String(savedId));
    defaultExpenseAccountId = String(savedExists ? savedId : cashInHand?.id || '');
    render();
  }

  function render() {
    const activeExpenses = expenses.filter((e) => e.status === 'ACTIVE');
    const activeExpTotal = activeExpenses.reduce((s, e) => s + Number(e.amount || 0), 0);
    const unpaidCredit = activeExpenses.filter((e) => getPayStatus(e) !== 'PAID' && getRemaining(e) > 0);
    const creditDueTotal = unpaidCredit.reduce((s, e) => s + getRemaining(e), 0);
    const paidTotal = Math.max(0, +(activeExpTotal - creditDueTotal).toFixed(2));

    const isStaffTab = activeTab === 'staff';
    const isCreditTab = activeTab === 'credit';
    const headerTitle = isStaffTab ? 'Staff &amp; Salaries' : isCreditTab ? 'Unpaid Bills' : 'Expenses &amp; Credit';
    const headerSub = isStaffTab
      ? 'Manage monthly &amp; daily staff pay, partial payments, and advances'
      : isCreditTab
        ? 'Settle unpaid and partial shop bills'
        : 'Record paid or credit expenses and settle unpaid bills';

    const staffTotalRate = staff.reduce((s, st) => s + Number(st.monthly_salary || 0), 0);
    const staffTotalPaid = staff.reduce((s, st) => s + Number(st.pay_cycle === 'daily' ? st.paid_today : st.paid_this_month || 0), 0);
    const staffTotalDue = staff.reduce((s, st) => s + Number(st.remaining_this_month || 0), 0);
    const staffTotalAdv = staff.reduce((s, st) => s + Number(st.credit_balance || 0), 0);

    const kpiHtml = isStaffTab
      ? `<div class="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-4">
           ${renderBentoStatCard({ label: 'Total Staff', value: String(staff.length), hero: true })}
           ${renderBentoStatCard({ label: 'Total Pay', value: money(staffTotalRate) })}
           ${renderBentoStatCard({ label: 'Paid', value: money(staffTotalPaid), variant: 'orb', valueClass: 'text-emerald-400' })}
           ${renderBentoStatCard({
             label: staffTotalAdv > 0 ? 'Due / Extra Advance' : 'Left to Pay',
             value: money(staffTotalDue),
             sub: staffTotalAdv > 0 ? `Extra Advance: ${money(staffTotalAdv)}` : `${staff.filter((s) => s.is_due).length} due`,
             variant: 'dashes',
             valueClass: staffTotalDue > 0 ? 'text-red-500' : 'text-emerald-400',
           })}
         </div>`
      : isCreditTab
        ? `<div class="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-2">
             ${renderBentoStatCard({
               label: 'Unpaid Bills Total',
               value: money(creditDueTotal),
               sub: `${unpaidCredit.length} unpaid bills`,
               hero: true,
               valueClass: creditDueTotal > 0 ? 'text-red-500' : 'text-ink',
             })}
             ${renderBentoStatCard({ label: 'Already Paid (All Bills)', value: money(paidTotal), variant: 'orb', valueClass: 'text-emerald-400' })}
           </div>`
        : `<div class="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-3">
             ${renderBentoStatCard({ label: 'Total Expenses', value: money(activeExpTotal), hero: true })}
             ${renderBentoStatCard({ label: 'Paid', value: money(paidTotal), variant: 'orb', valueClass: 'text-emerald-400' })}
             ${renderBentoStatCard({
               label: 'Unpaid Bills',
               value: money(creditDueTotal),
               sub: `${unpaidCredit.length} unpaid`,
               variant: 'dashes',
               valueClass: creditDueTotal > 0 ? 'text-red-500' : 'text-ink',
             })}
           </div>`;

    root.innerHTML = `
      <header class="flex flex-wrap items-center justify-between gap-4 border-b border-border px-8 py-5 md:px-12">
        <div>
          <h1 class="font-display text-2xl font-bold text-ink">${headerTitle}</h1>
          <p class="text-sm text-ink-secondary">${headerSub}</p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          ${renderHeaderAccountSelector({
            id: 'exp-account-swap',
            label: 'Pay From:',
            accounts,
            selectedId: defaultExpenseAccountId,
          })}
          ${
            isStaffTab
              ? `<button type="button" id="btn-add-staff" class="ripple-host rounded-xl bg-accent px-4 py-2.5 text-sm font-bold text-accent-ink hover:bg-accent-hover">+ Add Staff</button>`
              : `${
                  !isCreditTab
                    ? `<details class="relative">
                         <summary class="ripple-host cursor-pointer list-none rounded-xl border border-border bg-surface-raised px-3.5 py-2.5 text-sm font-semibold text-ink-secondary hover:border-accent hover:text-accent">
                           More ▾
                         </summary>
                         <div class="absolute right-0 z-30 mt-2 w-52 space-y-2 rounded-2xl border border-border bg-surface p-3 shadow-modal">
                           <button type="button" id="btn-exp-import" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-left text-xs font-semibold text-ink-secondary hover:border-accent hover:text-accent">Import Excel</button>
                           <button type="button" id="btn-exp-manage-cats" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-left text-xs font-semibold text-ink-secondary hover:border-accent hover:text-accent">Categories</button>
                         </div>
                       </details>`
                    : ''
                }
                <button type="button" id="btn-add-expense" class="ripple-host rounded-xl bg-accent px-4 py-2.5 text-sm font-bold text-accent-ink hover:bg-accent-hover">+ Add Expense</button>`
          }
        </div>
      </header>

      <div class="flex min-h-0 flex-1 overflow-hidden">
        <aside id="exp-sidebar"></aside>
        <div class="flex-1 overflow-y-auto px-8 py-6 md:px-12">
          ${kpiHtml}
          <div id="exp-tab-body"></div>
        </div>
      </div>
    `;

    renderCategorySidebar(root.querySelector('#exp-sidebar'), {
      title: 'Sections',
      headerIcon: 'creditCard',
      items: [
        { key: 'expenses', label: 'All Expenses', count: expenses.length },
        { key: 'credit', label: 'Unpaid Bills', count: unpaidCredit.length },
        { key: 'staff', label: 'Staff & Salaries', count: staff.length },
      ],
      activeKey: activeTab,
      onSelect: (key) => {
        activeTab = key;
        render();
      },
    });

    const body = root.querySelector('#exp-tab-body');
    if (activeTab === 'expenses') body.innerHTML = renderExpensesTab();
    else if (activeTab === 'staff') body.innerHTML = renderStaffTab();
    else body.innerHTML = renderCreditTab(unpaidCredit);

    attachRippleAll(root, '.ripple-host');
    wireEvents();
  }

  function renderStatusBadge(e) {
    if (e.status === 'REVERSED') {
      return '<span class="rounded-full bg-surface-elevated px-2.5 py-0.5 text-[11px] font-semibold text-ink-muted">Reversed</span>';
    }
    const st = getPayStatus(e);
    if (st === 'UNPAID') {
      return '<span class="rounded-full bg-red-500/15 px-2.5 py-0.5 text-[11px] font-bold text-red-400">On Credit</span>';
    }
    if (st === 'PARTIAL') {
      return '<span class="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-bold text-amber-400">Partial</span>';
    }
    return '<span class="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-bold text-emerald-400">Paid</span>';
  }

  function renderExpensesTab() {
    const pg = paginateArray(expenses, page, pageSize);
    page = pg.page;
    return `
      <div class="mb-4 flex flex-wrap items-center gap-3">
        <input id="exp-search" type="search" value="${esc(search)}" placeholder="Search description or ref..." class="w-56 rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" />
        <select id="exp-cat" class="rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">
          <option value="All">All Categories</option>
          ${categories.map((c) => `<option value="${esc(c)}" ${c === filterCat ? 'selected' : ''}>${esc(c)}</option>`).join('')}
        </select>
        <select id="exp-acct" class="rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">
          <option value="">All Accounts</option>
          ${accounts.map((a) => `<option value="${a.id}" ${String(a.id) === String(filterAcct) ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}
        </select>
        <label class="flex cursor-pointer items-center gap-2 text-sm text-ink-secondary">
          <input id="exp-show-rev" type="checkbox" ${includeReversed ? 'checked' : ''} class="h-4 w-4 accent-accent" /> Show Reversed
        </label>
      </div>

      <div class="overflow-x-auto rounded-2xl border border-border bg-surface p-4">
        <table class="w-full text-left text-sm">
          <thead class="border-b border-border text-xs uppercase text-ink-muted">
            <tr>
              <th class="px-3 py-2.5">Date</th>
              <th class="px-3 py-2.5">Category</th>
              <th class="px-3 py-2.5">Description</th>
              <th class="px-3 py-2.5">Account</th>
              <th class="px-3 py-2.5">Status</th>
              <th class="px-3 py-2.5 text-right">Amount</th>
              <th class="px-3 py-2.5 text-right">Action</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-border">
            ${
              pg.items.length === 0
                ? '<tr><td colspan="7" class="px-3 py-8 text-center text-ink-muted">No expenses found.</td></tr>'
                : pg.items
                    .map((e) => {
                      const rem = getRemaining(e);
                      const canPay = e.status === 'ACTIVE' && getPayStatus(e) !== 'PAID' && rem > 0;
                      return `
                  <tr class="${e.status === 'REVERSED' ? 'opacity-50' : ''}">
                    <td class="px-3 py-2.5 text-xs text-ink-secondary">${esc(e.expense_date)}</td>
                    <td class="px-3 py-2.5 font-medium text-ink">${esc(e.category)}</td>
                    <td class="px-3 py-2.5 text-ink-secondary">${esc(e.description || '—')}${e.reference ? ` <span class="text-xs text-ink-muted">(${esc(e.reference)})</span>` : ''}</td>
                    <td class="px-3 py-2.5 text-ink-secondary">${esc(e.account_name || '—')}</td>
                    <td class="px-3 py-2.5">${renderStatusBadge(e)}</td>
                    <td class="px-3 py-2.5 text-right font-nums font-semibold text-red-500">
                      ${money(e.amount)}
                      ${canPay && Number(e.paid_amount || 0) > 0 ? `<div class="text-[11px] text-ink-muted">Due: ${money(rem)}</div>` : ''}
                    </td>
                    <td class="px-3 py-2.5 text-right">
                      <div class="inline-flex items-center justify-end gap-1.5">
                        ${
                          canPay
                            ? `<button type="button" data-pay-credit="${e.id}" class="rounded-lg bg-accent px-2.5 py-1 text-xs font-bold text-accent-ink hover:bg-accent-hover">Pay Now</button>`
                            : ''
                        }
                        ${
                          e.status === 'ACTIVE'
                            ? renderRowMenuHtml({
                                items: [
                                  { label: 'Reverse Expense', attrs: `data-reverse-exp="${e.id}"`, danger: true },
                                ],
                              })
                            : '<span class="text-xs font-medium text-ink-muted">Reversed</span>'
                        }
                      </div>
                    </td>
                  </tr>`;
                    })
                    .join('')
            }
          </tbody>
        </table>
      </div>
      ${renderPaginationBarHtml({ ...pg, idPrefix: 'exp-pg' })}`;
  }

  function renderCreditTab(unpaidCredit) {
    const creditPg = paginateArray(unpaidCredit, page, pageSize);
    page = creditPg.page;
    return `
      <div class="overflow-x-auto rounded-2xl border border-border bg-surface p-4">
        <div class="mb-3 flex items-center justify-between">
          <h3 class="font-display text-base font-bold text-ink">Unpaid Bills</h3>
          <span class="text-xs text-ink-muted">Click Pay Now when you settle a bill</span>
        </div>
        <table class="w-full text-left text-sm">
          <thead class="border-b border-border text-xs uppercase text-ink-muted">
            <tr>
              <th class="px-3 py-2.5">Date</th>
              <th class="px-3 py-2.5">Category</th>
              <th class="px-3 py-2.5">Description</th>
              <th class="px-3 py-2.5 text-right">Total</th>
              <th class="px-3 py-2.5 text-right">Paid</th>
              <th class="px-3 py-2.5 text-right">Remaining</th>
              <th class="px-3 py-2.5">Status</th>
              <th class="px-3 py-2.5 text-right">Action</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-border">
            ${
              creditPg.items.length === 0
                ? '<tr><td colspan="8" class="px-3 py-8 text-center text-ink-muted">No unpaid bills. All clear!</td></tr>'
                : creditPg.items
                    .map((e) => {
                      const rem = getRemaining(e);
                      return `
                  <tr>
                    <td class="px-3 py-2.5 text-xs text-ink-secondary">${esc(e.expense_date)}</td>
                    <td class="px-3 py-2.5 font-medium text-ink">${esc(e.category)}</td>
                    <td class="px-3 py-2.5 text-ink-secondary">${esc(e.description || '—')}</td>
                    <td class="px-3 py-2.5 text-right font-nums">${money(e.amount)}</td>
                    <td class="px-3 py-2.5 text-right font-nums text-emerald-400">${money(e.paid_amount || 0)}</td>
                    <td class="px-3 py-2.5 text-right font-nums font-bold text-red-500">${money(rem)}</td>
                    <td class="px-3 py-2.5">${renderStatusBadge(e)}</td>
                    <td class="px-3 py-2.5 text-right">
                      <button type="button" data-pay-credit="${e.id}" class="rounded-lg bg-accent px-3 py-1 text-xs font-bold text-accent-ink hover:bg-accent-hover">Pay Now</button>
                    </td>
                  </tr>`;
                    })
                    .join('')
            }
          </tbody>
        </table>
      </div>
      ${renderPaginationBarHtml({ ...creditPg, idPrefix: 'exp-pg' })}`;
  }

  function renderStaffTab() {
    const dueCount = staff.filter((st) => st.is_due).length;

    return `
      <div class="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface-raised p-3">
        <div class="flex flex-wrap items-center gap-3">
          <label class="flex items-center gap-2 text-xs text-ink-secondary">
            <span>Month:</span>
            <input id="staff-month-filter" type="month" value="${esc(staffMonth)}" class="rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs text-ink" />
          </label>
          ${dueCount > 0 ? `<span class="rounded-full bg-red-500/15 px-2.5 py-0.5 text-xs font-bold text-red-400">${dueCount} Pay Due</span>` : '<span class="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-xs font-bold text-emerald-400">All Salaries Clear</span>'}
        </div>
      </div>

      ${
        staff.length === 0
          ? '<div class="rounded-2xl border border-border bg-surface-raised p-8 text-center text-sm text-ink-muted">No staff added yet. Click "+ Add Staff" above to track monthly or daily wages.</div>'
          : `<div class="overflow-x-auto rounded-2xl border border-border bg-surface p-4">
              <table class="w-full text-left text-sm">
                <thead class="border-b border-border text-xs uppercase text-ink-muted">
                  <tr>
                    <th class="px-3 py-2.5">Name</th>
                    <th class="px-3 py-2.5">Role</th>
                    <th class="px-3 py-2.5">Pay Type</th>
                    <th class="px-3 py-2.5 text-right">Base Salary</th>
                    <th class="px-3 py-2.5 text-right">Paid</th>
                    <th class="px-3 py-2.5 text-right">Due / Advance</th>
                    <th class="px-3 py-2.5">Status</th>
                    <th class="px-3 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-border">
                  ${staff
                    .map((st) => {
                      const isDaily = st.pay_cycle === 'daily';
                      const rem = Number(st.remaining_this_month || 0);
                      const credit = Number(st.credit_balance || 0);
                      const paid = Number(isDaily ? st.paid_today : st.paid_this_month || 0);
                      const adv = Number(st.advance_this_month || 0);
                      const salary = Number(st.monthly_salary || 0);
                      let dueLabel = 'Paid';
                      let badgeClass = 'bg-emerald-500/15 text-emerald-400';
                      if (credit > 0) {
                        dueLabel = `Advance ${money(credit)}`;
                        badgeClass = 'bg-sky-500/15 text-sky-400';
                      } else if (rem > 0) {
                        if (st.pay_status === 'partial') {
                          dueLabel = st.is_due ? 'Partial (Due)' : 'Partial';
                          badgeClass = 'bg-amber-500/15 text-amber-400';
                        } else if (st.is_due) {
                          dueLabel = st.days_overdue > 0 ? `Late ${st.days_overdue}d` : 'Due Today';
                          badgeClass = 'bg-red-500/15 text-red-400';
                        } else {
                          dueLabel = `Day ${st.salary_due_day || 1}`;
                          badgeClass = 'bg-amber-500/15 text-amber-400';
                        }
                      } else if (isDaily) {
                        dueLabel = 'Paid Today';
                      }
                      const balHtml = credit > 0
                        ? `<span class="text-sky-400">+${money(credit)} Adv</span>`
                        : `<span class="${rem > 0 ? 'text-red-400' : 'text-emerald-400'}">${money(rem)}</span>`;
                      return `
                        <tr class="hover:bg-surface-raised/60">
                          <td class="px-3 py-2.5 font-semibold text-ink">${esc(st.name)}${st.phone ? `<div class="text-[11px] font-normal text-ink-muted">${esc(st.phone)}</div>` : ''}</td>
                          <td class="px-3 py-2.5 text-ink-secondary">${esc(st.role || 'Staff')}</td>
                          <td class="px-3 py-2.5 text-xs"><span class="rounded-md border border-border bg-surface-raised px-2 py-0.5 font-medium text-ink-secondary">${isDaily ? 'Daily' : `Monthly (${st.salary_due_day || 1})`}</span></td>
                          <td class="px-3 py-2.5 text-right font-nums text-ink">${money(salary)}${isDaily ? '/day' : ''}${Number(st.deduction_this_month || 0) > 0 ? `<div class="text-[10px] text-red-400">Cut: -${money(st.deduction_this_month)}</div>` : ''}</td>
                          <td class="px-3 py-2.5 text-right font-nums text-emerald-400">${money(paid)}${!isDaily && adv > 0 ? `<div class="text-[10px] text-ink-muted">Adv: ${money(adv)}</div>` : ''}</td>
                          <td class="px-3 py-2.5 text-right font-nums font-bold">${balHtml}</td>
                          <td class="px-3 py-2.5"><span class="rounded-full px-2 py-0.5 text-[11px] font-bold ${badgeClass}">${dueLabel}</span></td>
                          <td class="px-3 py-2.5 text-right">
                            <div class="inline-flex items-center gap-1.5">
                              <button type="button" data-pay-staff="${st.id}" class="rounded-lg bg-accent px-2.5 py-1 text-xs font-bold text-accent-ink hover:bg-accent-hover">Pay</button>
                              ${renderRowMenuHtml({
                                items: [
                                  { label: 'Cut / Deduct', attrs: `data-deduct-staff="${st.id}"` },
                                  { label: 'Delete Staff', attrs: `data-del-staff="${st.id}"`, danger: true },
                                ],
                              })}
                            </div>
                          </td>
                        </tr>`;
                    })
                    .join('')}
                </tbody>
              </table>
            </div>`
      }`;
  }

  function wireEvents() {
    wireRowMenus(root);
    root.querySelectorAll('[data-del-staff]').forEach((btn) =>
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.delStaff);
        const st = staff.find((x) => Number(x.id) === id);
        if (!st) return;
        const rem = Number(st.remaining_this_month || 0);
        if (rem <= 0.01) {
          const ok = await confirmAction({
            title: 'Delete Staff?',
            message: `Remove "${st.name}"? Past salary records stay safe.`,
            confirmLabel: 'Delete',
          });
          if (!ok) return;
          try {
            await posApi.expenses.deleteStaff(id);
            toaster.success('Staff removed.');
            load();
          } catch (err) {
            toaster.error(err.message);
          }
          return;
        }
        const acctOpts = accounts
          .map((a) => `<option value="${a.id}" ${String(a.id) === String(defaultExpenseAccountId) ? 'selected' : ''}>${esc(a.name)} (${money(a.current_balance)})</option>`)
          .join('');
        const ov = openModal(
          `Delete "${st.name}"`,
          `
          <div class="rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-ink-secondary">
            <strong class="text-ink">${esc(st.name)}</strong> still has <strong class="font-nums text-red-400">${money(rem)}</strong> left to pay.
          </div>
          <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Choose Action</span>
            <select id="del-staff-mode" name="mode" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">
              <option value="pay">Pay Remaining ${money(rem)} Now &amp; Remove</option>
              <option value="skip">Remove Without Paying</option>
            </select></label>
          <label id="del-staff-acct" class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Pay From Account</span>
            <select name="accountId" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">${acctOpts}</select></label>
          `,
          async (fd) => {
            if (fd.get('mode') === 'pay') {
              await posApi.expenses.payStaffSalary({
                staffId: id,
                payType: 'full',
                payMonth: staffMonth,
                accountId: Number(fd.get('accountId')),
                notes: 'Final pay before staff removal',
              });
            }
            await posApi.expenses.deleteStaff(id);
            toaster.success('Staff removed.');
          }
        );
        const modeEl = ov.querySelector('#del-staff-mode');
        const acctWrap = ov.querySelector('#del-staff-acct');
        modeEl.addEventListener('change', () => acctWrap.classList.toggle('hidden', modeEl.value !== 'pay'));
      })
    );
    wireHeaderAccountSelector(root, {
      id: 'exp-account-swap',
      onChange: async (val) => {
        defaultExpenseAccountId = val;
        await posApi.settings.set({ default_expense_account_id: defaultExpenseAccountId });
        const acct = accounts.find((a) => String(a.id) === String(defaultExpenseAccountId));
        toaster.success(`Default expense account set to ${acct ? acct.name : 'selected account'}.`);
      },
    });
    root.querySelector('#btn-exp-import')?.addEventListener('click', () => {
      const today = new Date().toISOString().slice(0, 10);
      openExcelImportModal({
        title: 'Import Expenses from Excel / CSV',
        templateFilename: 'expenses-import-template',
        fields: [
          { key: 'category', label: 'Category', required: true, aliases: ['expense category', 'type', 'group'], sample: 'Electricity' },
          { key: 'amount', label: 'Amount', required: true, aliases: ['total', 'bill', 'cost', 'price', 'pkr'], sample: 10000 },
          { key: 'expenseDate', label: 'Date', aliases: ['expense date', 'bill date'], sample: today },
          { key: 'description', label: 'Description', aliases: ['details', 'item', 'particulars', 'title'], sample: 'WAPDA Monthly Bill' },
          { key: 'paymentMode', label: 'Status (paid/credit/partial)', aliases: ['status', 'payment status', 'mode'], sample: 'paid' },
          { key: 'paidAmount', label: 'Amount Paid', aliases: ['paid', 'paid amount'], sample: 10000 },
          { key: 'reference', label: 'Reference', aliases: ['ref', 'bill no', 'receipt'], sample: 'BILL-001' },
          { key: 'notes', label: 'Notes', aliases: ['note', 'remarks'], sample: '' },
        ],
        validateRow: (r) => {
          if (!String(r.category || '').trim()) return 'Missing Category';
          if (cleanNumber(r.amount, 0) <= 0) return 'Invalid Amount';
          return null;
        },
        onImportRow: async (r) => {
          const amt = cleanNumber(r.amount, 0);
          const rawMode = String(r.paymentMode || '').toLowerCase();
          const paidVal = cleanNumber(r.paidAmount, -1);
          let paymentMode = 'paid';
          if (rawMode.includes('credit') || rawMode.includes('unpaid')) paymentMode = 'credit';
          else if (rawMode.includes('partial') || (paidVal > 0 && paidVal < amt)) paymentMode = 'partial';
          await posApi.expenses.record({
            category: String(r.category).trim(),
            amount: amt,
            expenseDate: cleanDate(r.expenseDate, today),
            accountId: Number(defaultExpenseAccountId),
            description: String(r.description || r.category).trim(),
            reference: r.reference ? String(r.reference).trim() : null,
            notes: r.notes ? String(r.notes).trim() : null,
            paymentMode,
            paidAmount: paymentMode === 'partial' ? (paidVal > 0 && paidVal < amt ? paidVal : amt / 2) : null,
          });
        },
        onDone: load,
      });
    });
    root.querySelector('#btn-exp-manage-cats')?.addEventListener('click', () => {
      openManageCategoriesModal({
        title: 'Manage Expense Categories',
        itemNoun: 'expenses',
        categories,
        countOf: (cat) => expenses.filter((e) => e.category === cat).length,
        onAdd: (name) => posApi.expenses.addCategory(name),
        onRename: (oldName, newName) => posApi.expenses.renameCategory(oldName, newName),
        onDelete: (cat, opts) => posApi.expenses.deleteCategory(cat, opts),
        onDone: load,
      });
    });
    root.querySelector('#btn-add-expense')?.addEventListener('click', openExpenseModal);
    root.querySelector('#exp-search')?.addEventListener('input', (e) => {
      search = e.target.value;
      load();
    });
    root.querySelector('#exp-cat')?.addEventListener('change', (e) => {
      filterCat = e.target.value;
      load();
    });
    root.querySelector('#exp-acct')?.addEventListener('change', (e) => {
      filterAcct = e.target.value;
      load();
    });
    root.querySelector('#exp-show-rev')?.addEventListener('change', (e) => {
      includeReversed = e.target.checked;
      page = 1;
      load();
    });
    const pg = paginateArray(expenses, page, pageSize);
    wirePaginationBar(root, {
      idPrefix: 'exp-pg',
      page: pg.page,
      totalPages: pg.totalPages,
      onPageChange: (next) => {
        page = next;
        render();
      },
      onPageSizeChange: (nextSize) => {
        pageSize = nextSize;
        page = 1;
        render();
      },
    });
    root.querySelectorAll('[data-pay-credit]').forEach((btn) =>
      btn.addEventListener('click', () => openPayCreditModal(Number(btn.dataset.payCredit)))
    );
    root.querySelector('#btn-add-staff')?.addEventListener('click', () => openNewStaffModal());
    root.querySelector('#staff-month-filter')?.addEventListener('change', (e) => {
      staffMonth = e.target.value || new Date().toISOString().slice(0, 7);
      load();
    });
    root.querySelectorAll('[data-pay-staff]').forEach((btn) =>
      btn.addEventListener('click', () => openPayStaffModal(Number(btn.dataset.payStaff)))
    );
    root.querySelectorAll('[data-deduct-staff]').forEach((btn) =>
      btn.addEventListener('click', () => openDeductStaffModal(Number(btn.dataset.deductStaff)))
    );
    root.querySelectorAll('[data-reverse-exp]').forEach((btn) =>
      btn.addEventListener('click', async () => {
        const ok = await confirmAction({
          title: 'Reverse Expense?',
          message: 'This will refund any paid amount back to the account and mark the expense as Reversed.',
          confirmLabel: 'Reverse Expense',
        });
        if (!ok) return;
        try {
          await posApi.expenses.reverse(Number(btn.dataset.reverseExp));
          toaster.success('Expense reversed.');
          load();
        } catch (err) {
          toaster.error(err.message);
        }
      })
    );
  }

  function openNewStaffModal() {
    const ov = openModal(
      'Add Staff Member',
      `
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Staff Name</span>
        <input name="name" required placeholder="e.g. Ali, Usman" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
      <div class="grid grid-cols-2 gap-2">
        <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Role</span>
          <input name="role" value="Staff" placeholder="e.g. Chef, Waiter, Rider" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
        <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Phone (Optional)</span>
          <input name="phone" placeholder="0300-1234567" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
      </div>
      <div class="grid grid-cols-3 gap-2">
        <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Pay Type</span>
          <select id="new-staff-cycle" name="payCycle" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">
            <option value="monthly">Monthly</option>
            <option value="daily">Daily (Rozana)</option>
          </select></label>
        <label class="text-sm"><span id="new-staff-rate-lbl" class="mb-1 block font-medium text-ink-secondary">Monthly Salary</span>
          <input name="monthlySalary" type="number" min="0" step="0.01" required value="0" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
        <label id="new-staff-due-wrap" class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Due Day (1-28)</span>
          <input name="salaryDueDay" type="number" min="1" max="28" value="1" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
      </div>
      `,
      async (fd) => {
        await posApi.expenses.createStaff({
          name: fd.get('name'),
          role: fd.get('role'),
          phone: fd.get('phone'),
          payCycle: fd.get('payCycle') || 'monthly',
          monthlySalary: Number(fd.get('monthlySalary') || 0),
          salaryDueDay: Number(fd.get('salaryDueDay') || 1),
        });
        toaster.success('Staff member added.');
      }
    );
    const cycleEl = ov.querySelector('#new-staff-cycle');
    const rateLbl = ov.querySelector('#new-staff-rate-lbl');
    const dueWrap = ov.querySelector('#new-staff-due-wrap');
    const syncCycle = () => {
      const isDaily = cycleEl.value === 'daily';
      rateLbl.textContent = isDaily ? 'Daily Wage (PKR)' : 'Monthly Salary';
      dueWrap.classList.toggle('hidden', isDaily);
    };
    cycleEl.addEventListener('change', syncCycle);
    syncCycle();
  }

  function openDeductStaffModal(staffId) {
    const st = staff.find((s) => Number(s.id) === Number(staffId));
    if (!st) return;
    openModal(
      `Salary Cutting — ${st.name}`,
      `
      <div class="rounded-xl border border-border bg-surface-raised p-3 text-xs space-y-1">
        <div class="flex justify-between"><span class="text-ink-muted">Month</span><span class="font-semibold text-ink">${esc(staffMonth)}</span></div>
        <div class="flex justify-between"><span class="text-ink-muted">Base Salary</span><span class="font-nums text-ink">${money(st.monthly_salary)}</span></div>
        <div class="flex justify-between"><span class="text-ink-muted">Already Cut</span><span class="font-nums text-red-400">-${money(st.deduction_this_month || 0)}</span></div>
      </div>
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Cutting Amount (PKR)</span>
        <input name="amount" type="number" min="1" step="0.01" required placeholder="e.g. 500" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Reason</span>
        <input name="reason" required placeholder="e.g. 1 day absent, late, breakage" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
      `,
      async (fd) => {
        await posApi.expenses.deductStaff({
          staffId: st.id,
          amount: Number(fd.get('amount') || 0),
          reason: fd.get('reason'),
          payMonth: staffMonth,
        });
        toaster.success(`Salary cutting saved for ${st.name}.`);
      }
    );
  }

  function openPayStaffModal(staffId) {
    const st = staff.find((s) => Number(s.id) === Number(staffId));
    if (!st) return;
    const isDaily = st.pay_cycle === 'daily';
    const rem = Math.max(0, Number(st.remaining_this_month || 0));
    const credit = Number(st.credit_balance || 0);
    const paidSoFar = Number(isDaily ? st.paid_today : st.paid_this_month || 0);
    const acctOpts = accounts
      .map((a) => `<option value="${a.id}" ${String(a.id) === String(defaultExpenseAccountId) ? 'selected' : ''}>${esc(a.name)} (${money(a.current_balance)})</option>`)
      .join('');
    const idempKey = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const ov = openModal(
      `Pay ${st.name}`,
      `
      <div class="rounded-xl border border-border bg-surface-raised p-3 text-xs space-y-1">
        <div class="flex justify-between"><span class="text-ink-muted">${isDaily ? 'Pay Cycle' : 'Month'}</span><span class="font-semibold text-ink">${isDaily ? 'Daily (Today)' : esc(staffMonth)}</span></div>
        <div class="flex justify-between"><span class="text-ink-muted">Base ${isDaily ? 'Daily Wage' : 'Salary'}</span><span class="font-nums text-ink">${money(st.monthly_salary)}</span></div>
        ${Number(st.deduction_this_month || 0) > 0 ? `<div class="flex justify-between"><span class="text-ink-muted">Cutting / Deduction</span><span class="font-nums text-red-400">-${money(st.deduction_this_month)}</span></div>` : ''}
        <div class="flex justify-between"><span class="text-ink-muted">Already Paid</span><span class="font-nums text-emerald-400">${money(paidSoFar)}</span></div>
        ${
          credit > 0
            ? `<div class="flex justify-between"><span class="text-ink-muted">Current Advance Credit</span><span class="font-nums font-bold text-sky-400">+${money(credit)}</span></div>`
            : `<div class="flex justify-between"><span class="text-ink-muted">Remaining Due</span><span class="font-nums font-bold ${rem > 0 ? 'text-red-400' : 'text-emerald-400'}">${money(rem)}</span></div>`
        }
      </div>
      <div class="grid grid-cols-2 gap-2">
        <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Payment Type</span>
          <select id="staff-pay-type" name="payType" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">
            ${rem > 0 ? '<option value="full">Full Salary (Pay Remaining)</option>' : ''}
            <option value="partial">Partial (Some Now, Rest Later)</option>
            <option value="advance">Advance / Extra Pay</option>
          </select></label>
        <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Amount (PKR)</span>
          <input id="staff-pay-amt" name="amount" type="number" min="0.01" step="0.01" required value="${rem > 0 ? rem : ''}" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
      </div>
      <div id="staff-pay-preview" class="text-xs font-medium text-ink-secondary px-1"></div>
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Pay From Account</span>
        <select name="accountId" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">${acctOpts}</select></label>
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Notes (Optional)</span>
        <input name="notes" placeholder="e.g. Half month salary" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
      `,
      async (fd) => {
        await posApi.expenses.payStaffSalary({
          staffId: st.id,
          payType: fd.get('payType'),
          amount: Number(fd.get('amount') || 0),
          payMonth: staffMonth,
          accountId: fd.get('accountId') ? Number(fd.get('accountId')) : null,
          notes: fd.get('notes'),
          idempotencyKey: idempKey,
        });
        toaster.success(`Payment recorded for ${st.name}.`);
      }
    );
    const typeEl = ov.querySelector('#staff-pay-type');
    const amtEl = ov.querySelector('#staff-pay-amt');
    const prevEl = ov.querySelector('#staff-pay-preview');
    const syncStaffPay = () => {
      const t = typeEl.value;
      if (t === 'full' && rem > 0) {
        amtEl.value = rem;
        amtEl.readOnly = true;
      } else {
        amtEl.readOnly = false;
      }
      const paying = Number(amtEl.value || 0);
      if (paying > rem) {
        const extraAdv = +(credit + (paying - rem)).toFixed(2);
        prevEl.innerHTML = `<span class="text-sky-400">Overpay: Extra ${money(extraAdv)} will be saved as Advance Credit.</span>`;
      } else if (paying < rem) {
        const willRemain = +(rem - paying).toFixed(2);
        prevEl.innerHTML = `<span class="text-amber-400">Partial: ${money(willRemain)} will remain due for later.</span>`;
      } else {
        prevEl.innerHTML = `<span class="text-emerald-400">Salary will be fully paid (${money(0)} remaining).</span>`;
      }
    };
    typeEl.addEventListener('change', syncStaffPay);
    amtEl.addEventListener('input', syncStaffPay);
    syncStaffPay();
  }

  function openModal(title, bodyHtml, onSubmit) {
    const overlay = document.createElement('div');
    overlay.className = 'fixed inset-0 z-50 flex items-center justify-center p-4';
    overlay.innerHTML = `
      <div class="scrim absolute inset-0 bg-black/55 backdrop-blur-sm"></div>
      <form class="relative w-full max-w-md rounded-2xl border border-border bg-surface p-6 shadow-modal">
        <div class="mb-4 flex items-center justify-between">
          <h3 class="font-display text-lg font-bold text-ink">${esc(title)}</h3>
          <button type="button" class="close-btn rounded-lg p-1 text-ink-muted hover:text-ink"><span class="h-5 w-5 block">${iconMarkup('close')}</span></button>
        </div>
        <div class="flex flex-col gap-3">${bodyHtml}</div>
        <div class="mt-5 flex justify-end gap-2">
          <button type="button" class="close-btn rounded-xl border border-border px-4 py-2 text-sm font-medium text-ink-secondary">Cancel</button>
          <button type="submit" class="rounded-xl bg-accent px-4 py-2 text-sm font-bold text-accent-ink hover:bg-accent-hover">Save</button>
        </div>
      </form>
    `;
    document.body.appendChild(overlay);
    const close = () => overlay.remove();
    overlay.querySelector('.scrim').addEventListener('click', close);
    overlay.querySelectorAll('.close-btn').forEach((b) => b.addEventListener('click', close));
    const submitBtn = overlay.querySelector('button[type="submit"]');
    let inFlight = false;
    overlay.querySelector('form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (inFlight) return;
      inFlight = true;
      if (submitBtn) submitBtn.disabled = true;
      try {
        await onSubmit(new FormData(e.target), overlay);
        close();
        await load();
      } catch (err) {
        toaster.error(err.message);
      } finally {
        inFlight = false;
        if (submitBtn) submitBtn.disabled = false;
      }
    });
    return overlay;
  }

  function buildAccountOptions(selectedId) {
    // Non-petty accounts first (Cash in Hand default), then Petty Cash
    const sorted = [...accounts].sort((a, b) => Number(Boolean(a.is_petty)) - Number(Boolean(b.is_petty)));
    return sorted
      .map((a) => {
        const prefix = a.is_petty ? '🪙 [Petty Cash] ' : '';
        const sel = String(a.id) === String(selectedId) ? 'selected' : '';
        return `<option value="${a.id}" ${sel}>${prefix}${esc(a.name)} (${money(a.current_balance)})</option>`;
      })
      .join('');
  }

  function openExpenseModal() {
    const acctOpts = buildAccountOptions(defaultExpenseAccountId);
    const today = new Date().toISOString().slice(0, 10);
    const idempotencyKey = `exp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const ov = openModal(
      'Record Expense',
      `
      <div class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Category</span>
        ${renderCategoryPickerHtml({ idPrefix: 'exp-new-cat', categories, value: categories[0] || '', placeholder: 'Select category' })}
      </div>
      <div class="grid grid-cols-2 gap-2">
        <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Amount (PKR)</span>
          <input name="amount" id="exp-amt-input" type="number" min="0.01" step="0.01" required class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
        <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Date</span>
          <input name="expenseDate" type="date" value="${today}" required class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
      </div>
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Payment Status</span>
        <select name="paymentMode" id="exp-pay-mode" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">
          <option value="paid">Paid Now (Full payment)</option>
          <option value="partial">Partially Paid (Kuch payment ho gayi)</option>
          <option value="credit">Unpaid / On Credit (Pay Later)</option>
        </select></label>
      <div id="exp-partial-wrap" class="hidden grid-cols-2 gap-2">
        <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Amount Paid Now</span>
          <input name="paidAmount" id="exp-paid-input" type="number" min="0.01" step="0.01" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
        <div class="rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm">
          <span class="block text-[11px] font-medium text-ink-muted">Remaining (Abhi baqi hai)</span>
          <span id="exp-rem-preview" class="font-nums font-bold text-red-400">Rs. 0</span>
        </div>
      </div>
      <label id="exp-acct-wrap" class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Pay From Account</span>
        <select id="exp-acct-sel" name="accountId" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">${acctOpts}</select></label>
      <div id="exp-bal-warn" class="hidden rounded-xl border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs font-medium text-red-400"></div>
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Description</span>
        <input name="description" required placeholder="What was paid for?" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
      <div class="grid grid-cols-2 gap-2">
        <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Receipt / Ref (Optional)</span>
          <input name="reference" placeholder="Bill # or ref" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
        <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Notes (Optional)</span>
          <input name="notes" placeholder="Optional note" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
      </div>
      `,
      async (fd) => {
        const paymentMode = fd.get('paymentMode');
        await posApi.expenses.record({
          category: fd.get('category'),
          amount: Number(fd.get('amount')),
          expenseDate: fd.get('expenseDate'),
          accountId: Number(fd.get('accountId') || defaultExpenseAccountId),
          description: fd.get('description'),
          reference: fd.get('reference'),
          notes: fd.get('notes'),
          paymentMode,
          paidAmount: paymentMode === 'partial' ? Number(fd.get('paidAmount')) : null,
          idempotencyKey,
        });
        toaster.success(paymentMode === 'credit' ? 'Unpaid bill recorded.' : paymentMode === 'partial' ? 'Partially paid expense recorded.' : 'Expense recorded.');
      }
    );
    wireCategoryPicker(ov, {
      idPrefix: 'exp-new-cat',
      categories,
      placeholder: 'Select category',
      onAdd: (name) => posApi.expenses.addCategory(name),
    });
    const modeSel = ov.querySelector('#exp-pay-mode');
    const acctWrap = ov.querySelector('#exp-acct-wrap');
    const acctSel = ov.querySelector('#exp-acct-sel');
    const balWarn = ov.querySelector('#exp-bal-warn');
    const partialWrap = ov.querySelector('#exp-partial-wrap');
    const amtInput = ov.querySelector('#exp-amt-input');
    const paidInput = ov.querySelector('#exp-paid-input');
    const remPreview = ov.querySelector('#exp-rem-preview');

    function syncPartial() {
      const m = modeSel.value;
      const total = Number(amtInput?.value || 0);
      const paid = Number(paidInput?.value || 0);
      const cashNow = m === 'credit' ? 0 : m === 'partial' ? paid : total;
      const chosenAcct = accounts.find((a) => String(a.id) === String(acctSel?.value));
      const overBal = cashNow > 0 && chosenAcct && cashNow > Number(chosenAcct.current_balance || 0) + 0.001;
      if (balWarn) {
        balWarn.classList.toggle('hidden', !overBal);
        if (overBal) {
          balWarn.textContent = `Warning: "${chosenAcct.name}" only has ${money(chosenAcct.current_balance)}. Pick another account, add Cash In, or use On Credit / Partial.`;
        }
      }
      acctWrap?.classList.toggle('hidden', m === 'credit');
      partialWrap?.classList.toggle('hidden', m !== 'partial');
      partialWrap?.classList.toggle('grid', m === 'partial');
      if (paidInput) paidInput.required = m === 'partial';
      if (remPreview) remPreview.textContent = money(Math.max(0, total - paid));
    }
    modeSel?.addEventListener('change', syncPartial);
    acctSel?.addEventListener('change', syncPartial);
    amtInput?.addEventListener('input', syncPartial);
    paidInput?.addEventListener('input', syncPartial);
  }

  function openPayCreditModal(expenseId) {
    const exp = expenses.find((x) => x.id === expenseId);
    if (!exp) return;
    const rem = getRemaining(exp);
    const acctOpts = buildAccountOptions(defaultExpenseAccountId);
    const idempotencyKey = `exppay_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    openModal(
      `Pay Credit: ${exp.category}`,
      `
      <p class="text-xs text-ink-secondary">
        Remaining due: <strong class="text-red-400">${money(rem)}</strong>
        ${exp.description ? ` — ${esc(exp.description)}` : ''}
      </p>
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Pay From Account</span>
        <select name="accountId" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">${acctOpts}</select></label>
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Payment Amount (PKR)</span>
        <input name="amount" type="number" min="0.01" max="${rem}" step="0.01" value="${rem}" required class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Notes (Optional)</span>
        <input name="notes" placeholder="Payment reference" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
      `,
      async (fd) => {
        await posApi.expenses.payCredit({
          expenseId,
          accountId: Number(fd.get('accountId')),
          amount: Number(fd.get('amount')),
          notes: fd.get('notes'),
          idempotencyKey,
        });
        toaster.success('Credit payment recorded.');
      }
    );
  }

  load().catch((err) => toaster.error(err.message));
  return root;
}
