'use strict';

import { iconMarkup } from '../shell/icons.js';
import { attachRippleAll } from '../shell/ripple.js';
import { toaster } from '../shell/toast.js';
import { getAdminHubModules, isPinnedToDock, pinToDock, unpinFromDock, subscribeDockPrefs } from '../shell/dockPrefs.js';
import { t } from '../shell/lang.js';
import { posApi } from '../shell/posApi.js';
import { renderCategorySidebar } from '../shell/categorySidebar.js';
import { renderBentoStatCard, getMinimalDecorVariant } from './shared/bentoCard.js';
import { formatPkr } from './shared/pkrFormat.js';

function money(n) {
  return formatPkr(n);
}

const SIDEBAR_LABELS = {
  analytics: 'Reports',
  'smartkode-ai': 'SmartKode AI',
  accounts: 'Cash & Accounts',
  expenses: 'Expenses & Credit',
  inventory: 'Stock',
  customers: 'Customers',
};

export function renderAdminHub({ onNavigate }) {
  const root = document.createElement('div');
  root.className = 'flex h-full w-full flex-col overflow-hidden bg-surface-main';

  let ctxMenu = null;
  function closeCtxMenu() {
    if (ctxMenu) {
      ctxMenu.remove();
      ctxMenu = null;
    }
  }
  const onDocClick = () => closeCtxMenu();
  document.addEventListener('click', onDocClick);

  function showBoxContextMenu(x, y, mod) {
    closeCtxMenu();
    const pinned = isPinnedToDock(mod.id);
    const menu = document.createElement('div');
    menu.className = 'fixed z-[9999] min-w-[175px] rounded-xl border border-border bg-surface p-1.5 shadow-modal';
    menu.style.left = `${Math.min(x, window.innerWidth - 190)}px`;
    menu.style.top = `${Math.min(y, window.innerHeight - 100)}px`;
    menu.innerHTML = `
      <button type="button" data-ctx="open" class="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold text-ink hover:bg-surface-elevated">
        Open ${t(mod.id) || mod.title}
      </button>
      <button type="button" data-ctx="pin" class="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold ${pinned ? 'text-red-400' : 'text-accent'} hover:bg-surface-elevated">
        ${pinned ? 'Unpin from Dock' : '+ Add to Dock'}
      </button>`;
    menu.querySelector('[data-ctx="open"]').addEventListener('click', () => {
      closeCtxMenu();
      onNavigate(mod.id);
    });
    menu.querySelector('[data-ctx="pin"]').addEventListener('click', () => {
      closeCtxMenu();
      if (pinned) {
        unpinFromDock(mod.id);
        toaster.show(`"${t(mod.id) || mod.title}" removed from dock.`, { duration: 1800 });
      } else {
        pinToDock(mod.id);
        toaster.success(`"${t(mod.id) || mod.title}" added to dock.`);
      }
    });
    document.body.appendChild(menu);
    ctxMenu = menu;
  }

  function render() {
    const adminModules = getAdminHubModules();

    root.innerHTML = `
      <header class="flex flex-wrap items-center justify-between gap-4 border-b border-border px-8 py-5 md:px-12">
        <div>
          <p class="text-xs font-semibold uppercase tracking-wider text-accent">Secured Workspace</p>
          <h1 class="font-display text-2xl font-bold text-ink">Admin Management</h1>
        </div>
        <p class="text-xs text-ink-muted">Use the left sidebar to open modules or click ⋮ to pin/unpin on Dock</p>
      </header>

      <div class="flex min-h-0 flex-1 overflow-hidden">
        <aside id="admin-hub-sidebar"></aside>
        <div class="flex-1 overflow-y-auto px-8 py-6 md:px-12">
          <div class="mx-auto flex max-w-6xl flex-col gap-6">
            <section id="admin-fin-overview"></section>
            <section id="petty-cash-widget" class="rounded-2xl border border-amber-500/40 bg-surface p-5 shadow-card"></section>
          </div>
        </div>
      </div>
    `;

    const sidebarEl = root.querySelector('#admin-hub-sidebar');
    renderCategorySidebar(sidebarEl, {
      title: 'Modules',
      headerIcon: 'lock',
      items: [
        { key: 'overview', label: 'Overview' },
        ...adminModules.map((m) => ({
          key: m.id,
          label: SIDEBAR_LABELS[m.id] || t(m.id) || m.title,
        })),
      ],
      activeKey: 'overview',
      onSelect: (key) => {
        if (key === 'overview') return;
        onNavigate(key);
      },
    });

    sidebarEl?.querySelectorAll('[data-sidebar-key]').forEach((btn) => {
      const key = btn.dataset.sidebarKey;
      const mod = adminModules.find((m) => m.id === key);
      if (!mod) return;
      const pinned = isPinnedToDock(mod.id);
      const dots = document.createElement('span');
      dots.role = 'button';
      dots.tabIndex = 0;
      dots.title = pinned ? 'Pinned to Dock (click for options)' : 'Pin to Dock';
      dots.className = `ml-auto flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-md text-xs font-bold transition-colors ${
        pinned ? 'text-accent hover:bg-accent/15' : 'text-ink-muted hover:bg-surface-elevated hover:text-ink'
      }`;
      dots.textContent = '⋮';
      dots.addEventListener('click', (e) => {
        e.stopPropagation();
        e.preventDefault();
        const r = dots.getBoundingClientRect();
        showBoxContextMenu(r.right + 4, r.top, mod);
      });
      dots.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.stopPropagation();
          e.preventDefault();
          const r = dots.getBoundingClientRect();
          showBoxContextMenu(r.right + 4, r.top, mod);
        }
      });
      btn.appendChild(dots);

      btn.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        showBoxContextMenu(e.clientX, e.clientY, mod);
      });
    });

    root.querySelectorAll('.pin-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.dataset.pinId;
        if (isPinnedToDock(id)) {
          unpinFromDock(id);
          toaster.show('Removed from dock.', { duration: 1800 });
        } else {
          pinToDock(id);
          toaster.success('Added to dock.');
        }
      });
    });

    attachRippleAll(root, '.pin-btn');
    loadFinancialOverview();
    loadPettyWidget();
  }

  let snapshotPreset = 'month'; // 'today' | 'week' | 'month' | 'year' | 'custom'
  const todayYmd = () => new Date().toISOString().slice(0, 10);
  let customStart = todayYmd().slice(0, 8) + '01';
  let customEnd = todayYmd();

  function getSnapshotRange() {
    const now = new Date();
    const end = now.toISOString();
    let start;
    let label = 'This Month';
    if (snapshotPreset === 'today') {
      start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0).toISOString();
      label = 'Today';
    } else if (snapshotPreset === 'week') {
      const d = new Date(now);
      d.setDate(now.getDate() - now.getDay());
      d.setHours(0, 0, 0, 0);
      start = d.toISOString();
      label = 'This Week';
    } else if (snapshotPreset === 'year') {
      start = new Date(now.getFullYear(), 0, 1, 0, 0, 0, 0).toISOString();
      label = 'This Year';
    } else if (snapshotPreset === 'custom') {
      const s = customStart ? new Date(`${customStart}T00:00:00`) : new Date(now.getFullYear(), now.getMonth(), 1);
      const e = customEnd ? new Date(`${customEnd}T23:59:59`) : now;
      return { startDate: s.toISOString(), endDate: e.toISOString(), label: `${customStart} → ${customEnd}` };
    } else {
      start = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0).toISOString();
      label = 'This Month';
    }
    return { startDate: start, endDate: end, label };
  }

  async function loadFinancialOverview() {
    const box = root.querySelector('#admin-fin-overview');
    if (!box) return;
    try {
      const { startDate, endDate, label } = getSnapshotRange();
      const pnl = await posApi.reports.getProfitAndLoss({ startDate, endDate });
      const cards = [
        { label: `Total Sales (${label})`, sub: `${pnl.orderCount || 0} orders`, val: money(pnl.netRevenue), route: 'analytics', tone: 'text-ink' },
        { label: 'Gross Profit', sub: 'Sales minus stock cost', val: money(pnl.grossProfit), route: 'analytics', tone: 'text-emerald-400' },
        { label: 'Net Profit', sub: 'After expenses', val: money(pnl.netProfit), route: 'analytics', tone: Number(pnl.netProfit) >= 0 ? 'text-accent' : 'text-red-400' },
        { label: 'Cash in Hand', sub: 'Counter cash', val: money(pnl.cashInHand), route: 'accounts', tone: 'text-accent' },
        { label: 'Total Cash & Bank', sub: 'All company accounts', val: money(pnl.totalCashAndBank), route: 'accounts', tone: 'text-ink' },
        { label: 'Reserved Funds', sub: 'Dobara stock khareedne ka paisa', val: money(pnl.reservedFundsTotal), route: 'inventory', tone: 'text-amber-400' },
        { label: 'Available Funds', sub: 'Free to spend', val: money(pnl.availableFundsTotal), route: 'accounts', tone: 'text-emerald-400' },
        { label: 'Supplier Outstanding', sub: `Supplier ko dena hai (${pnl.openPayablesCount || 0})`, val: money(pnl.totalOutstandingPayables), route: 'inventory', tone: Number(pnl.totalOutstandingPayables) > 0 ? 'text-red-400' : 'text-ink' },
        { label: 'Unpaid Bills', sub: `Abhi baqi hai (${pnl.unpaidBillsCount || 0})`, val: money(pnl.unpaidBillsTotal), route: 'expenses', tone: Number(pnl.unpaidBillsTotal) > 0 ? 'text-red-400' : 'text-ink' },
        { label: 'Low Stock Alerts', sub: 'Items need restock', val: `${pnl.lowStockCount || 0} items`, route: 'inventory', tone: Number(pnl.lowStockCount) > 0 ? 'text-amber-400' : 'text-ink' },
      ];
      const presets = [
        ['today', 'Today'],
        ['week', 'Week'],
        ['month', 'Month'],
        ['year', 'Year'],
        ['custom', 'Custom'],
      ];
      box.innerHTML = `
        <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <h2 class="font-display text-xs font-bold uppercase tracking-wider text-ink-muted">Live Business Snapshot (${label})</h2>
          </div>
          <div class="flex flex-wrap items-center gap-1.5">
            ${presets
              .map(
                ([k, lbl]) => `<button type="button" data-snap-preset="${k}"
                  class="rounded-lg border px-2.5 py-1 text-[11px] font-bold transition-colors ${
                    snapshotPreset === k
                      ? 'border-accent bg-accent text-accent-ink'
                      : 'border-border bg-surface text-ink-secondary hover:border-accent/50 hover:text-ink'
                  }">${lbl}</button>`
              )
              .join('')}
            ${
              snapshotPreset === 'custom'
                ? `<div class="ml-1 flex items-center gap-1.5">
                     <input type="date" id="snap-start" value="${customStart}" class="rounded-lg border border-border bg-surface px-2 py-1 text-[11px] text-ink" />
                     <span class="text-[11px] text-ink-muted">to</span>
                     <input type="date" id="snap-end" value="${customEnd}" class="rounded-lg border border-border bg-surface px-2 py-1 text-[11px] text-ink" />
                   </div>`
                : ''
            }
          </div>
        </div>
        <div class="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
          ${cards
            .map((c, idx) =>
              renderBentoStatCard({
                label: c.label,
                value: c.val,
                sub: c.sub,
                hero: idx === 0,
                variant: getMinimalDecorVariant(idx),
                valueClass: idx === 0 ? 'text-accent-ink' : c.tone,
                tag: 'button',
                attrs: `type="button" data-ov-route="${c.route}"`,
              })
            )
            .join('')}
        </div>`;
      box.querySelectorAll('[data-snap-preset]').forEach((btn) => {
        btn.addEventListener('click', () => {
          snapshotPreset = btn.dataset.snapPreset;
          loadFinancialOverview();
        });
      });
      box.querySelector('#snap-start')?.addEventListener('change', (e) => {
        customStart = e.target.value;
        loadFinancialOverview();
      });
      box.querySelector('#snap-end')?.addEventListener('change', (e) => {
        customEnd = e.target.value;
        loadFinancialOverview();
      });
      box.querySelectorAll('[data-ov-route]').forEach((btn) => {
        btn.addEventListener('click', () => onNavigate(btn.dataset.ovRoute));
      });
    } catch (_) {
      box.innerHTML = '';
    }
  }

  async function ensurePettyAccount(accounts) {
    let petty = accounts.find((a) => Boolean(a.is_petty));
    if (!petty) {
      petty = await posApi.accounts.create({ name: 'Petty Cash', type: 'cash', isPetty: true, openingBalance: 0 });
    }
    return petty;
  }

  function openPettyModal(title, bodyHtml, onSubmit) {
    const overlay = document.createElement('div');
    overlay.className = 'fixed inset-0 z-50 flex items-center justify-center p-4';
    overlay.innerHTML = `
      <div class="scrim fixed inset-0 bg-black/50 backdrop-blur-sm"></div>
      <form class="relative z-10 w-full max-w-md rounded-2xl border border-border bg-surface p-6 shadow-modal">
        <div class="mb-4 flex items-center justify-between">
          <h3 class="font-display text-lg font-bold text-ink">${title}</h3>
          <button type="button" class="close-btn text-sm text-ink-muted hover:text-ink">✕</button>
        </div>
        <div class="flex flex-col gap-3">${bodyHtml}</div>
        <div class="mt-5 flex justify-end gap-2">
          <button type="button" class="close-btn rounded-xl border border-border px-4 py-2 text-sm text-ink-secondary">Cancel</button>
          <button type="submit" class="ripple-host rounded-xl bg-accent px-4 py-2 text-sm font-bold text-accent-ink hover:bg-accent-hover">Save</button>
        </div>
      </form>`;
    document.body.appendChild(overlay);
    const close = () => overlay.remove();
    overlay.querySelector('.scrim').addEventListener('click', close);
    overlay.querySelectorAll('.close-btn').forEach((b) => b.addEventListener('click', close));
    overlay.querySelector('form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await onSubmit(new FormData(e.target));
        close();
        await loadPettyWidget();
      } catch (err) {
        toaster.error(err.message);
      }
    });
  }

  async function loadPettyWidget() {
    const box = root.querySelector('#petty-cash-widget');
    if (!box) return;
    let accounts = [];
    let expCategories = [];
    try {
      [accounts, expCategories] = await Promise.all([posApi.accounts.list(), posApi.expenses.listCategories()]);
    } catch {
      return;
    }
    const cashAcct =
      accounts.find((a) => a.is_default && !a.is_petty) ||
      accounts.find((a) => a.type === 'cash' && !a.is_petty) ||
      null;
    const pettyAcct = accounts.find((a) => Boolean(a.is_petty)) || null;
    const pettyBal = pettyAcct ? Number(pettyAcct.current_balance || 0) : 0;
    const cashBal = accounts
      .filter((a) => a.type === 'cash' && !a.is_petty)
      .reduce((s, a) => s + Number(a.current_balance || 0), 0);

    box.innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-4">
        <div class="flex items-center gap-4">
          <span class="flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-2xl">🪙</span>
          <div>
            <div class="flex items-center gap-2">
              <h2 class="font-display text-base font-bold text-ink">Petty Cash (Office Expenses)</h2>
              <span class="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-500">Separate from Cash in Hand</span>
            </div>
            <div class="mt-1 flex flex-wrap items-center gap-4 text-sm">
              <span class="text-ink-secondary">Petty Cash: <strong class="font-nums text-lg text-accent">${money(pettyBal)}</strong></span>
              <span class="text-ink-muted">•</span>
              <span class="text-ink-secondary">Cash in Hand: <strong class="font-nums text-ink">${money(cashBal)}</strong></span>
            </div>
          </div>
        </div>
        <div class="flex flex-wrap gap-2">
          <button type="button" id="petty-add-btn" class="ripple-host rounded-xl bg-accent px-3.5 py-2 text-xs font-bold text-accent-ink hover:bg-accent-hover">+ Add from Cash in Hand</button>
          <button type="button" id="petty-use-btn" class="ripple-host rounded-xl border border-border bg-surface-raised px-3.5 py-2 text-xs font-semibold text-ink hover:border-accent">- Use (Office Expense)</button>
          ${pettyBal > 0 ? `<button type="button" id="petty-return-btn" class="ripple-host rounded-xl border border-border bg-surface-raised px-3.5 py-2 text-xs font-semibold text-ink-secondary hover:border-accent hover:text-accent">↩ Return to Cash in Hand</button>` : ''}
        </div>
      </div>`;

    box.querySelector('#petty-add-btn')?.addEventListener('click', () => {
      if (!cashAcct) {
        toaster.error('No Cash in Hand account found.');
        return;
      }
      openPettyModal(
        'Add to Petty Cash (from Cash in Hand)',
        `
        <p class="text-xs text-ink-secondary">This amount will be minus from <strong>${cashAcct.name}</strong> (${money(cashAcct.current_balance)}) and added to Petty Cash.</p>
        <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Amount (Rs.)</span>
          <input name="amount" type="number" min="1" step="0.01" required placeholder="e.g. 2000" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
        <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Note</span>
          <input name="description" value="Petty cash top-up" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
        `,
        async (fd) => {
          const p = await ensurePettyAccount(accounts);
          await posApi.accounts.transfer({
            fromAccountId: cashAcct.id,
            toAccountId: p.id,
            amount: Number(fd.get('amount')),
            description: fd.get('description') || 'Petty cash top-up',
          });
          toaster.success('Added to Petty Cash from Cash in Hand.');
        }
      );
    });

    box.querySelector('#petty-use-btn')?.addEventListener('click', () => {
      if (!pettyAcct || pettyBal <= 0) {
        toaster.error('Petty Cash is empty. Add money from Cash in Hand first.');
        return;
      }
      const today = new Date().toISOString().slice(0, 10);
      openPettyModal(
        'Use Petty Cash (Office Expense)',
        `
        <p class="text-xs text-ink-secondary">Available Petty Cash: <strong class="font-nums text-accent">${money(pettyBal)}</strong></p>
        <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Category</span>
          <input name="category" list="petty-exp-cats" required placeholder="e.g. Tea / Office Supplies" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" />
          <datalist id="petty-exp-cats">${expCategories.map((c) => `<option value="${c}">`).join('')}</datalist>
        </label>
        <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Amount (Rs.)</span>
          <input name="amount" type="number" min="1" max="${pettyBal}" step="0.01" required class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
        <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">What was bought?</span>
          <input name="description" required placeholder="e.g. Tea, cleaning items" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
        `,
        async (fd) => {
          await posApi.expenses.record({
            category: fd.get('category'),
            amount: Number(fd.get('amount')),
            expenseDate: today,
            accountId: pettyAcct.id,
            description: fd.get('description'),
          });
          toaster.success('Petty Cash expense recorded.');
        }
      );
    });

    box.querySelector('#petty-return-btn')?.addEventListener('click', () => {
      if (!cashAcct || !pettyAcct) return;
      openPettyModal(
        'Return Petty Cash to Cash in Hand',
        `
        <p class="text-xs text-ink-secondary">This amount will be minus from Petty Cash (${money(pettyBal)}) and added back to <strong>${cashAcct.name}</strong>.</p>
        <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Amount (Rs.)</span>
          <input name="amount" type="number" min="1" max="${pettyBal}" step="0.01" value="${pettyBal}" required class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
        <label class="text-sm"><span class="mb-1 block font-medium text-ink-secondary">Note</span>
          <input name="description" value="Returned unused petty cash to Cash in Hand" class="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink" /></label>
        `,
        async (fd) => {
          await posApi.accounts.transfer({
            fromAccountId: pettyAcct.id,
            toAccountId: cashAcct.id,
            amount: Number(fd.get('amount')),
            description: fd.get('description') || 'Returned to Cash in Hand',
          });
          toaster.success('Returned to Cash in Hand.');
        }
      );
    });
  }

  render();
  const unsub = subscribeDockPrefs(() => render());
  root._cleanup = () => {
    unsub();
    closeCtxMenu();
    document.removeEventListener('click', onDocClick);
  };
  return root;
}
