'use strict';

import { posApi } from '../shell/posApi.js';
import { iconMarkup } from '../shell/icons.js';
import { attachRippleAll } from '../shell/ripple.js';
import { toaster } from '../shell/toast.js';
import { renderCategorySidebar } from '../shell/categorySidebar.js';
import { paginateArray, renderPaginationBarHtml, wirePaginationBar } from './shared/pagination.js';
import { renderBentoStatCard, cardDecorSvg, getDecorVariant } from './shared/bentoCard.js';
import { formatPkr } from './shared/pkrFormat.js';

function money(n) {
  return formatPkr(n);
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

const TYPE_LABEL = { cash: 'Cash', bank: 'Bank', wallet: 'Wallet' };

export function renderAccounts() {
  const root = document.createElement('div');
  root.className = 'flex h-full w-full flex-col overflow-hidden bg-surface';

  let activeSection = 'all'; // 'all' | 'cash' | 'bank' | 'wallet' | 'transfers' | 'transactions'
  let accounts = [];
  let txns = [];
  let reconciliations = [];
  let filterAccountId = '';
  let filterTxnType = '';
  let txnPage = 1;
  let txnPageSize = 50;

  async function load() {
    [accounts, txns, reconciliations] = await Promise.all([
      posApi.accounts.list(),
      posApi.accounts.listTransactions({
        accountId: filterAccountId || null,
        txnType: filterTxnType || null,
        limit: 200,
      }),
      posApi.accounts.listReconciliations({ limit: 25 }).catch(() => []),
    ]);
    render();
  }

  function render() {
    const companyAccounts = accounts.filter((a) => !a.is_petty);
    const pettyAccounts = accounts.filter((a) => Boolean(a.is_petty));
    const cashAccounts = companyAccounts.filter((a) => a.type === 'cash');
    const bankAccounts = companyAccounts.filter((a) => a.type === 'bank');
    const walletAccounts = companyAccounts.filter((a) => a.type === 'wallet');
    const totalCash = cashAccounts.reduce((s, a) => s + Number(a.current_balance || 0), 0);
    const totalBank = bankAccounts.reduce((s, a) => s + Number(a.current_balance || 0), 0);
    const totalWallet = walletAccounts.reduce((s, a) => s + Number(a.current_balance || 0), 0);
    const totalPetty = pettyAccounts.reduce((s, a) => s + Number(a.current_balance || 0), 0);
    const grandTotal = totalCash + totalBank + totalWallet;

    const showAccountsSection = activeSection !== 'transactions' && activeSection !== 'transfers';
    const visibleAccounts =
      activeSection === 'cash'
        ? cashAccounts
        : activeSection === 'bank'
          ? bankAccounts
          : activeSection === 'wallet'
            ? walletAccounts
            : activeSection === 'petty'
              ? pettyAccounts
              : companyAccounts;
    const visibleAcctIds = new Set(visibleAccounts.map((a) => String(a.id)));
    const visibleTxns =
      activeSection === 'transfers'
        ? txns.filter((t) => t.txn_type === 'transfer_in' || t.txn_type === 'transfer_out')
        : activeSection === 'cash' || activeSection === 'bank' || activeSection === 'wallet' || activeSection === 'petty'
          ? txns.filter((t) => visibleAcctIds.has(String(t.account_id)))
          : txns;
    const txnPg = paginateArray(visibleTxns, txnPage, txnPageSize);
    txnPage = txnPg.page;

    root.innerHTML = `
      <header class="flex flex-wrap items-center justify-between gap-4 border-b border-border px-8 py-5 md:px-12">
        <div>
          <h1 class="font-display text-2xl font-bold text-ink">Accounts &amp; Cash</h1>
          <p class="text-sm text-ink-secondary">Manage Cash in Hand, Bank Accounts, Digital Wallets, and transfers</p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <details class="relative">
            <summary class="ripple-host cursor-pointer list-none rounded-xl border border-border bg-surface-raised px-3.5 py-2.5 text-sm font-semibold text-ink-secondary hover:border-accent hover:text-accent">
              More ▾
            </summary>
            <div class="absolute right-0 z-30 mt-2 w-48 space-y-1.5 rounded-2xl border border-border bg-surface p-2.5 shadow-modal">
              <button type="button" id="btn-reconcile" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-left text-xs font-semibold text-ink-secondary hover:border-accent hover:text-accent">Cash Check</button>
              <button type="button" id="btn-new-acct" class="w-full rounded-xl border border-accent/40 bg-accent/10 px-3 py-2 text-left text-xs font-semibold text-accent hover:bg-accent/20">+ New Account</button>
            </div>
          </details>
          <button type="button" id="btn-cash-in" class="ripple-host rounded-xl bg-accent px-4 py-2.5 text-sm font-bold text-accent-ink hover:bg-accent-hover">+ Cash In</button>
          <button type="button" id="btn-cash-out" class="ripple-host rounded-xl border border-border bg-surface-raised px-4 py-2.5 text-sm font-semibold text-ink hover:border-accent/40">- Cash Out</button>
          <button type="button" id="btn-transfer" class="ripple-host rounded-xl border border-border bg-surface-raised px-4 py-2.5 text-sm font-semibold text-ink hover:border-accent/40">Transfer</button>
        </div>
      </header>

      <div class="flex min-h-0 flex-1 overflow-hidden">
        <aside id="acct-sidebar"></aside>
        <div class="flex-1 overflow-y-auto px-8 py-6 md:px-12">
          <div class="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            ${
              activeSection === 'petty'
                ? renderBentoStatCard({ label: 'Petty Cash Left', value: money(totalPetty), hero: true })
                : `${renderBentoStatCard({ label: 'Total Balance', value: money(grandTotal), hero: true })}
                   ${renderBentoStatCard({ label: 'Cash', value: money(totalCash), variant: 'waves', valueClass: 'text-accent' })}
                   ${renderBentoStatCard({ label: 'Bank', value: money(totalBank), variant: 'bars' })}
                   ${renderBentoStatCard({ label: 'Wallets', value: money(totalWallet), variant: 'arcs' })}`
            }
          </div>

          ${
            showAccountsSection
              ? `<section class="mb-8">
                  <h2 class="mb-3 font-display text-base font-bold text-ink">${
                    activeSection === 'all' ? 'Accounts' : TYPE_LABEL[activeSection] || 'Accounts'
                  }</h2>
                  <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    ${
                      visibleAccounts.length === 0
                        ? '<p class="col-span-full rounded-2xl border border-dashed border-border bg-surface-raised px-4 py-8 text-center text-sm text-ink-muted">No accounts in this category yet.</p>'
                        : visibleAccounts
                            .map(
                              (a, idx) => `
                          <div class="relative overflow-hidden rounded-2xl border border-border bg-surface p-4 shadow-card transition-colors hover:border-accent/50">
                            ${cardDecorSvg(getDecorVariant(idx))}
                            <div class="relative z-10 flex items-center justify-between gap-2">
                              <span class="rounded-full bg-accent/10 px-2.5 py-0.5 text-xs font-semibold text-accent">${esc(TYPE_LABEL[a.type] || a.type)}</span>
                              <div class="relative flex items-center gap-1.5">
                                ${a.is_default ? '<span class="text-xs font-medium text-ink-muted">Default</span>' : ''}
                                <button type="button" data-acct-menu="${a.id}" title="Account options"
                                  class="flex h-7 w-7 items-center justify-center rounded-lg border border-border bg-surface-raised text-sm font-bold text-ink-secondary hover:border-accent hover:text-accent">
                                  ⋮
                                </button>
                                <div id="acct-dropdown-${a.id}" class="acct-dropdown hidden absolute right-0 top-8 z-20 min-w-[130px] rounded-xl border border-border bg-surface p-1 shadow-modal">
                                  <button type="button" data-rename-acct="${a.id}"
                                    class="flex w-full items-center rounded-lg px-3 py-1.5 text-left text-xs font-semibold text-ink hover:bg-surface-elevated">
                                    Rename
                                  </button>
                                  ${
                                    a.is_default
                                      ? ''
                                      : `<button type="button" data-delete-acct="${a.id}"
                                          class="flex w-full items-center rounded-lg px-3 py-1.5 text-left text-xs font-semibold text-red-400 hover:bg-surface-elevated">
                                          Delete
                                        </button>`
                                  }
                                </div>
                              </div>
                            </div>
                            <p class="mt-2 font-display text-lg font-bold text-ink">${esc(a.name)}</p>
                            <p class="mt-1 font-nums text-2xl font-bold ${Number(a.current_balance) < 0 ? 'text-red-600' : 'text-ink'}">${money(a.current_balance)}</p>
                            <p class="mt-1 text-xs text-ink-muted">Opening: ${money(a.opening_balance)}</p>
                          </div>`
                            )
                            .join('')
                    }
                  </div>
                </section>`
              : ''
          }

          <section class="rounded-2xl border border-border bg-surface p-5">
            <div class="mb-4 flex flex-wrap items-center justify-between gap-3">
              <h2 class="font-display text-base font-bold text-ink">Transaction History</h2>
              <div class="flex flex-wrap gap-2">
                <select id="filter-acct" class="rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">
                  <option value="">All Accounts</option>
                  ${accounts.map((a) => `<option value="${a.id}" ${String(a.id) === String(filterAccountId) ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}
                </select>
                <select id="filter-type" class="rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">
                  <option value="">All Types</option>
                  <option value="sale" ${filterTxnType === 'sale' ? 'selected' : ''}>Sales</option>
                  <option value="cash_in" ${filterTxnType === 'cash_in' ? 'selected' : ''}>Cash In</option>
                  <option value="cash_out" ${filterTxnType === 'cash_out' ? 'selected' : ''}>Cash Out</option>
                  <option value="expense" ${filterTxnType === 'expense' ? 'selected' : ''}>Expenses</option>
                  <option value="inventory_purchase" ${filterTxnType === 'inventory_purchase' ? 'selected' : ''}>Inventory Purchases</option>
                  <option value="supplier_payment" ${filterTxnType === 'supplier_payment' ? 'selected' : ''}>Supplier Payments</option>
                  <option value="transfer_in" ${filterTxnType === 'transfer_in' ? 'selected' : ''}>Transfer In</option>
                  <option value="transfer_out" ${filterTxnType === 'transfer_out' ? 'selected' : ''}>Transfer Out</option>
                </select>
              </div>
            </div>

            <div class="overflow-x-auto">
              <table class="w-full text-left text-sm">
                <thead class="border-b border-border text-xs uppercase text-ink-muted">
                  <tr>
                    <th class="px-3 py-2.5">Date</th>
                    <th class="px-3 py-2.5">Account</th>
                    <th class="px-3 py-2.5">Type</th>
                    <th class="px-3 py-2.5">Description</th>
                    <th class="px-3 py-2.5 text-right">Amount</th>
                    <th class="px-3 py-2.5 text-right">Balance After</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-border">
                  ${
                    txnPg.items.length === 0
                      ? '<tr><td colspan="6" class="px-3 py-8 text-center text-ink-muted">No transactions recorded yet.</td></tr>'
                      : txnPg.items
                          .map(
                            (t) => `
                      <tr>
                        <td class="px-3 py-2.5 text-xs text-ink-secondary">${esc(String(t.created_at).slice(0, 16))}</td>
                        <td class="px-3 py-2.5 font-medium text-ink">${esc(t.account_name)}</td>
                        <td class="px-3 py-2.5 text-xs uppercase text-ink-secondary">${esc(String(t.txn_type).replace(/_/g, ' '))}</td>
                        <td class="px-3 py-2.5 text-ink-secondary">${esc(t.description || '—')}</td>
                        <td class="px-3 py-2.5 text-right font-nums font-semibold ${t.direction === 'in' ? 'text-green-600' : 'text-red-600'}">
                          ${t.direction === 'in' ? '+' : '-'}${money(t.amount)}
                        </td>
                        <td class="px-3 py-2.5 text-right font-nums text-ink">${money(t.balance_after)}</td>
                      </tr>`
                          )
                          .join('')
                  }
                </tbody>
              </table>
            </div>
            ${renderPaginationBarHtml({ ...txnPg, idPrefix: 'acct-pg' })}
          </section>
        </div>
      </div>
    `;

    renderCategorySidebar(root.querySelector('#acct-sidebar'), {
      title: 'Accounts',
      headerIcon: 'wallet',
      items: [
        { key: 'all', label: 'All Accounts', count: companyAccounts.length },
        { key: 'cash', label: 'Cash', count: cashAccounts.length },
        { key: 'bank', label: 'Bank', count: bankAccounts.length },
        { key: 'wallet', label: 'Wallets', count: walletAccounts.length },
        { key: 'petty', label: 'Petty Cash', count: pettyAccounts.length },
        { key: 'transfers', label: 'Transfers', count: txns.filter((t) => t.txn_type === 'transfer_in' || t.txn_type === 'transfer_out').length },
        { key: 'transactions', label: 'History', count: txns.length },
      ],
      activeKey: activeSection,
      onSelect: (key) => {
        activeSection = key;
        render();
      },
    });

    attachRippleAll(root, '.ripple-host');

    root.querySelector('#filter-acct')?.addEventListener('change', (e) => {
      filterAccountId = e.target.value;
      load();
    });
    root.querySelector('#filter-type')?.addEventListener('change', (e) => {
      filterTxnType = e.target.value;
      load();
    });

    root.querySelector('#btn-new-acct')?.addEventListener('click', openNewAccountModal);
    root.querySelectorAll('[data-acct-menu]').forEach((btn) =>
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.dataset.acctMenu;
        const dd = root.querySelector(`#acct-dropdown-${id}`);
        const wasHidden = dd?.classList.contains('hidden');
        root.querySelectorAll('.acct-dropdown').forEach((d) => d.classList.add('hidden'));
        if (wasHidden && dd) dd.classList.remove('hidden');
      })
    );
    root.addEventListener('click', () => {
      root.querySelectorAll('.acct-dropdown').forEach((d) => d.classList.add('hidden'));
    });
    root.querySelectorAll('[data-rename-acct]').forEach((btn) =>
      btn.addEventListener('click', () => {
        root.querySelectorAll('.acct-dropdown').forEach((d) => d.classList.add('hidden'));
        const acct = accounts.find((a) => String(a.id) === btn.dataset.renameAcct);
        if (acct) openRenameAccountModal(acct);
      })
    );
    root.querySelectorAll('[data-delete-acct]').forEach((btn) =>
      btn.addEventListener('click', () => {
        root.querySelectorAll('.acct-dropdown').forEach((d) => d.classList.add('hidden'));
        const acct = accounts.find((a) => String(a.id) === btn.dataset.deleteAcct);
        if (acct) openDeleteAccountModal(acct);
      })
    );
    root.querySelector('#btn-cash-in')?.addEventListener('click', () => openCashModal('in'));
    root.querySelector('#btn-cash-out')?.addEventListener('click', () => openCashModal('out'));
    root.querySelector('#btn-transfer')?.addEventListener('click', openTransferModal);
    root.querySelector('#btn-reconcile')?.addEventListener('click', openReconciliationModal);
    wirePaginationBar(root, {
      idPrefix: 'acct-pg',
      page: txnPg.page,
      totalPages: txnPg.totalPages,
      onPageChange: (next) => {
        txnPage = next;
        render();
      },
      onPageSizeChange: (nextSize) => {
        txnPageSize = nextSize;
        txnPage = 1;
        render();
      },
    });
  }

  function openModal(title, bodyHtml, onSubmit) {
    const overlay = document.createElement('div');
    overlay.className = 'fixed inset-0 z-50 flex items-center justify-center p-4';
    overlay.innerHTML = `
      <div class="scrim absolute inset-0 bg-black/50 backdrop-blur-sm"></div>
      <form class="relative w-full max-w-md rounded-2xl border border-border bg-surface p-6 shadow-modal">
        <div class="mb-4 flex items-center justify-between">
          <h3 class="font-display text-lg font-bold text-ink">${esc(title)}</h3>
          <button type="button" class="close-btn rounded-lg p-1 text-ink-muted hover:text-ink"><span class="h-5 w-5 block">${iconMarkup('close')}</span></button>
        </div>
        <div class="flex flex-col gap-3">${bodyHtml}</div>
        <div class="mt-5 flex justify-end gap-2">
          <button type="button" class="close-btn rounded-xl border border-border px-4 py-2 text-sm font-medium text-ink-secondary">Cancel</button>
          <button type="submit" class="rounded-xl bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-hover">Save</button>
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
        await onSubmit(new FormData(e.target));
        close();
        await load();
      } catch (err) {
        toaster.error(err.message);
      } finally {
        inFlight = false;
        if (submitBtn) submitBtn.disabled = false;
      }
    });
  }

  function openNewAccountModal() {
    const defaultType = activeSection === 'wallet' ? 'wallet' : activeSection === 'cash' ? 'cash' : 'bank';
    openModal(
      'New Account',
      `
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Account Name</span>
        <input name="name" required placeholder="e.g. HBL Business, JazzCash" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Account Type</span>
        <select name="type" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">
          <option value="bank" ${defaultType === 'bank' ? 'selected' : ''}>Bank</option>
          <option value="wallet" ${defaultType === 'wallet' ? 'selected' : ''}>Wallet</option>
          <option value="cash" ${defaultType === 'cash' ? 'selected' : ''}>Cash</option>
        </select></label>
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Opening Balance (PKR)</span>
        <input name="openingBalance" type="number" min="0" step="0.01" value="0" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
      `,
      async (fd) => {
        await posApi.accounts.create({
          name: fd.get('name'),
          type: fd.get('type'),
          openingBalance: Number(fd.get('openingBalance') || 0),
        });
        toaster.success('Account created.');
      }
    );
  }

  function openRenameAccountModal(acct) {
    openModal(
      `Rename "${acct.name}"`,
      `
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">New Account Name</span>
        <input name="name" required value="${esc(acct.name)}" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
      `,
      async (fd) => {
        await posApi.accounts.rename({ id: acct.id, name: fd.get('name') });
        toaster.success('Account renamed.');
      }
    );
  }

  function openDeleteAccountModal(acct) {
    const bal = Number(acct.current_balance || 0);
    const hasBalance = Math.abs(bal) > 0.001;
    const others = accounts.filter((a) => a.id !== acct.id && !a.is_petty);
    const otherOpts = others
      .map((a) => `<option value="${a.id}" ${a.is_default ? 'selected' : ''}>${esc(a.name)} (${money(a.current_balance)})</option>`)
      .join('');

    openModal(
      `Delete "${acct.name}"?`,
      hasBalance
        ? `
        <div class="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-ink">
          This account currently has a balance of <strong class="font-nums">${money(bal)}</strong>.
          What should happen to this amount?
        </div>
        <label class="flex items-start gap-2.5 rounded-xl border border-border bg-surface-raised p-3 text-sm cursor-pointer">
          <input type="radio" name="mode" value="transfer" checked class="mt-0.5 accent-accent" />
          <div class="flex-1">
            <span class="block font-semibold text-ink">Move balance to another account</span>
            <select name="transferToAccountId" class="mt-2 w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 text-sm text-ink">${otherOpts}</select>
          </div>
        </label>
        <label class="flex items-start gap-2.5 rounded-xl border border-border bg-surface-raised p-3 text-sm cursor-pointer">
          <input type="radio" name="mode" value="writeoff" class="mt-0.5 accent-accent" />
          <div>
            <span class="block font-semibold text-ink">Clear balance to Rs. 0 and delete</span>
            <span class="text-xs text-ink-muted">Records an adjustment so the account closes at zero</span>
          </div>
        </label>
        `
        : `<p class="text-sm text-ink-secondary">This account has a zero balance. Are you sure you want to delete it? Past transaction history will still be preserved.</p>`,
      async (fd) => {
        await posApi.accounts.delete({
          id: acct.id,
          mode: hasBalance ? fd.get('mode') : 'writeoff',
          transferToAccountId: hasBalance && fd.get('mode') === 'transfer' ? Number(fd.get('transferToAccountId')) : null,
        });
        toaster.success(`"${acct.name}" deleted.`);
      }
    );
  }

  function openCashModal(dir) {
    const opts = accounts.map((a) => `<option value="${a.id}">${esc(a.name)} (${money(a.current_balance)})</option>`).join('');
    openModal(
      dir === 'in' ? 'Cash Received (In)' : 'Cash Paid (Out)',
      `
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Account</span>
        <select name="accountId" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">${opts}</select></label>
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Amount (PKR)</span>
        <input name="amount" type="number" min="0.01" step="0.01" required class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Description</span>
        <input name="description" required placeholder="Reason / source" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
      `,
      async (fd) => {
        const payload = {
          accountId: Number(fd.get('accountId')),
          amount: Number(fd.get('amount')),
          description: fd.get('description'),
        };
        if (dir === 'in') await posApi.accounts.cashIn(payload);
        else await posApi.accounts.cashOut(payload);
        toaster.success(dir === 'in' ? 'Cash received recorded.' : 'Cash payment recorded.');
      }
    );
  }

  function openTransferModal() {
    if (accounts.length < 2) {
      toaster.error('Create at least two accounts to transfer between them.');
      return;
    }
    const opts = accounts.map((a) => `<option value="${a.id}">${esc(a.name)} (${money(a.current_balance)})</option>`).join('');
    openModal(
      'Transfer Between Accounts',
      `
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">From Account</span>
        <select name="fromAccountId" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">${opts}</select></label>
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">To Account</span>
        <select name="toAccountId" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">${opts}</select></label>
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Amount (PKR)</span>
        <input name="amount" type="number" min="0.01" step="0.01" required class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
      <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Description</span>
        <input name="description" placeholder="Optional note" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
      `,
      async (fd) => {
        await posApi.accounts.transfer({
          fromAccountId: Number(fd.get('fromAccountId')),
          toAccountId: Number(fd.get('toAccountId')),
          amount: Number(fd.get('amount')),
          description: fd.get('description'),
        });
        toaster.success('Transfer completed.');
      }
    );
  }

  function openReconciliationModal() {
    const cashList = accounts.filter((a) => !a.is_petty);
    const defaultAcct = cashList.find((a) => a.type === 'cash' && a.is_default) || cashList[0];
    if (!defaultAcct) return;
    const opts = cashList
      .map((a) => `<option value="${a.id}" data-bal="${a.current_balance}" ${a.id === defaultAcct.id ? 'selected' : ''}>${esc(a.name)} (${money(a.current_balance)})</option>`)
      .join('');

    const recentHtml =
      reconciliations.length === 0
        ? '<p class="text-xs text-ink-muted">No reconciliations recorded yet.</p>'
        : reconciliations
            .slice(0, 5)
            .map(
              (r) => `
          <div class="flex items-center justify-between rounded-lg border border-border bg-surface-raised px-2.5 py-1.5 text-xs">
            <div>
              <span class="font-semibold text-ink">${esc(r.account_name)}</span>
              <span class="text-ink-muted"> • ${esc(String(r.created_at).slice(0, 16))}</span>
              ${r.reason ? `<div class="text-ink-secondary">${esc(r.reason)}</div>` : ''}
            </div>
            <span class="font-nums font-bold ${Number(r.difference) === 0 ? 'text-emerald-400' : Number(r.difference) > 0 ? 'text-amber-400' : 'text-red-400'}">
              ${Number(r.difference) > 0 ? '+' : ''}${money(r.difference)}
            </span>
          </div>`
            )
            .join('');

    const overlay = document.createElement('div');
    overlay.className = 'fixed inset-0 z-50 flex items-center justify-center p-4';
    overlay.innerHTML = `
      <div class="scrim absolute inset-0 bg-black/55 backdrop-blur-sm"></div>
      <form class="relative z-10 w-full max-w-lg rounded-2xl border border-border bg-surface p-6 shadow-modal">
        <div class="mb-3 flex items-center justify-between">
          <div>
            <h3 class="font-display text-lg font-bold text-ink">Cash Reconciliation</h3>
            <p class="text-xs text-ink-secondary">Cash ka hisaab milana — compare system balance vs physical cash counted</p>
          </div>
          <button type="button" class="close-btn rounded-lg p-1 text-ink-muted hover:text-ink"><span class="h-5 w-5 block">${iconMarkup('close')}</span></button>
        </div>
        <div class="flex flex-col gap-3">
          <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Account</span>
            <select name="accountId" id="rec-acct" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink">${opts}</select></label>
          <div class="grid grid-cols-3 gap-2 rounded-xl border border-border bg-surface-raised p-3 text-center">
            <div>
              <p class="text-[11px] uppercase text-ink-muted">Expected</p>
              <p id="rec-expected" class="font-nums text-sm font-bold text-ink">${money(defaultAcct.current_balance)}</p>
            </div>
            <div>
              <p class="text-[11px] uppercase text-ink-muted">Counted</p>
              <p id="rec-counted-lbl" class="font-nums text-sm font-bold text-accent">${money(defaultAcct.current_balance)}</p>
            </div>
            <div>
              <p class="text-[11px] uppercase text-ink-muted">Difference</p>
              <p id="rec-diff" class="font-nums text-sm font-bold text-emerald-400">Rs. 0</p>
            </div>
          </div>
          <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Physical Cash Counted (PKR)</span>
            <input name="countedCash" id="rec-counted" type="number" min="0" step="0.01" value="${defaultAcct.current_balance}" required class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
          <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Reason for Difference (if any)</span>
            <input name="reason" placeholder="e.g. Change error, unrecorded expense, exact match" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
          <label class="flex items-center gap-2 text-xs text-ink-secondary">
            <input name="adjustBalance" type="checkbox" class="h-4 w-4 accent-accent" />
            <span>Adjust system account balance to match counted cash (creates audit adjustment)</span>
          </label>
          <div class="border-t border-border pt-2.5">
            <p class="mb-1.5 text-[11px] font-bold uppercase text-ink-muted">Recent Reconciliations</p>
            <div class="flex max-h-32 flex-col gap-1.5 overflow-y-auto">${recentHtml}</div>
          </div>
        </div>
        <div class="mt-4 flex justify-end gap-2">
          <button type="button" class="close-btn rounded-xl border border-border px-4 py-2 text-sm font-medium text-ink-secondary">Cancel</button>
          <button type="submit" class="rounded-xl bg-accent px-4 py-2 text-sm font-bold text-accent-ink hover:bg-accent-hover">Save Reconciliation</button>
        </div>
      </form>`;
    document.body.appendChild(overlay);
    const close = () => overlay.remove();
    overlay.querySelector('.scrim').addEventListener('click', close);
    overlay.querySelectorAll('.close-btn').forEach((b) => b.addEventListener('click', close));

    const acctSel = overlay.querySelector('#rec-acct');
    const countedInp = overlay.querySelector('#rec-counted');
    const expEl = overlay.querySelector('#rec-expected');
    const cntEl = overlay.querySelector('#rec-counted-lbl');
    const diffEl = overlay.querySelector('#rec-diff');

    function updateDiff() {
      const selOpt = acctSel.options[acctSel.selectedIndex];
      const expected = Number(selOpt?.dataset?.bal || 0);
      const counted = Number(countedInp.value || 0);
      const diff = +(counted - expected).toFixed(2);
      expEl.textContent = money(expected);
      cntEl.textContent = money(counted);
      diffEl.textContent = `${diff > 0 ? '+' : ''}${money(diff)}`;
      diffEl.className = `font-nums text-sm font-bold ${diff === 0 ? 'text-emerald-400' : diff > 0 ? 'text-amber-400' : 'text-red-400'}`;
    }
    acctSel.addEventListener('change', () => {
      const bal = Number(acctSel.options[acctSel.selectedIndex]?.dataset?.bal || 0);
      countedInp.value = bal;
      updateDiff();
    });
    countedInp.addEventListener('input', updateDiff);

    overlay.querySelector('form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        await posApi.accounts.reconcile({
          accountId: Number(fd.get('accountId')),
          countedCash: Number(fd.get('countedCash')),
          reason: fd.get('reason'),
          adjustBalance: fd.get('adjustBalance') === 'on',
        });
        toaster.success('Cash reconciliation saved.');
        close();
        await load();
      } catch (err) {
        toaster.error(err.message);
      }
    });
  }

  load().catch((err) => toaster.error(err.message));
  return root;
}
