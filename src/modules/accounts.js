'use strict';

import { posApi } from '../shell/posApi.js';
import { toaster } from '../shell/toast.js';
import { iconMarkup } from '../shell/icons.js';
import { businessDateKey } from '../shell/businessDay.js';
import { confirmAction } from '../shell/confirmDialog.js';
import { esc, openDialog, chip, btnPrimary, btnSecondary, inputCls } from './shared/ui.js';
import { money, fmtTime12, PRESETS, rangeForPreset, periodLabel } from './business/ui.js';

const TYPES = [
  { id: 'cash', label: 'Cash' },
  { id: 'wallet', label: 'Mobile Wallet' },
  { id: 'bank', label: 'Bank' },
];
const QUICK = [
  { name: 'Cash in Hand', type: 'cash' },
  { name: 'JazzCash', type: 'wallet' },
  { name: 'EasyPaisa', type: 'wallet' },
  { name: 'Bank Account', type: 'bank' },
];
const typeLabel = (t) => TYPES.find((x) => x.id === t)?.label || t;

/**
 * Accounts - where the customer's money goes (Cash in Hand, JazzCash, EasyPaisa, Bank...).
 * The cashier picks one of these in New Order. Cash accounts count in the Cash Box;
 * wallet and bank accounts do not. Nothing is deleted: "Remove" only hides an account.
 */
export function renderAccounts() {
  const root = document.createElement('div');
  root.className = 'flex h-full w-full flex-col overflow-hidden bg-surface-main';
  const S = { dayStart: '00:00', todayKey: '', preset: 'today', custom: {}, range: null, accounts: [], menu: null };

  async function boot() {
    try { S.dayStart = (await posApi.settings.getAll())?.day_start_time || '00:00'; } catch { /* default */ }
    S.todayKey = businessDateKey(new Date(), S.dayStart);
    S.range = rangeForPreset('today', S.todayKey);
    await load();
  }

  async function load() {
    try {
      S.accounts = (await posApi.accounts.summary({ from: S.range.from, to: S.range.to })).accounts;
    } catch (e) {
      root.innerHTML = `<div class="m-auto rounded-2xl border border-border bg-surface p-8 text-sm text-danger">${esc(e.message)}</div>`;
      return;
    }
    draw();
  }

  function draw() {
    const total = S.accounts.reduce((s, a) => s + a.received, 0);
    root.innerHTML = `
      <header class="border-b border-border bg-surface px-6 py-4">
        <div class="flex flex-wrap items-center gap-3">
          <div class="mr-auto"><h1 class="font-display text-2xl font-extrabold text-ink">Accounts</h1>
            <p class="text-sm text-ink-secondary">Where payments go · ${esc(periodLabel(S.range))} · day starts ${esc(fmtTime12(S.dayStart))}</p></div>
          <button type="button" data-add class="${btnPrimary}"><span class="h-4 w-4">${iconMarkup('plus')}</span> Add Account</button>
        </div>
        <div class="mt-3 flex flex-wrap items-center gap-2">
          ${PRESETS.map((p) => `<button type="button" data-preset="${p.id}" class="${chip(S.preset === p.id, '!py-2')}">${p.label}</button>`).join('')}
          ${S.preset === 'custom' ? `<input data-from type="date" value="${S.range.from}" class="${inputCls} !w-44 !py-2" /><span class="text-sm text-ink-muted">to</span><input data-to type="date" value="${S.range.to}" class="${inputCls} !w-44 !py-2" />` : ''}
        </div>
      </header>
      <div class="min-h-0 flex-1 overflow-y-auto">
        <div class="mx-auto w-full max-w-[1100px] p-6">
          <div class="mb-5 flex items-center justify-between rounded-2xl border border-accent bg-accent px-6 py-4 text-accent-ink">
            <span class="text-sm font-bold uppercase tracking-wide">Received in this period</span>
            <span class="font-display text-3xl font-extrabold tabular-nums">${money(total)}</span>
          </div>
          <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
            ${S.accounts.map((a) => `
              <div class="relative rounded-2xl border border-border bg-surface p-5 shadow-card">
                <div class="flex items-start justify-between gap-2">
                  <div class="min-w-0"><p class="truncate font-display text-lg font-extrabold text-ink">${esc(a.name)}</p>
                    <p class="mt-1 flex flex-wrap gap-2 text-xs font-bold">
                      <span class="rounded-full bg-surface-raised px-2.5 py-0.5 text-ink-secondary">${esc(typeLabel(a.type))}</span>
                      ${a.is_default ? '<span class="rounded-full bg-accent px-2.5 py-0.5 text-accent-ink">Default</span>' : ''}</p></div>
                  <button type="button" data-menu="${a.id}" aria-label="Options for ${esc(a.name)}" class="flex h-9 w-9 items-center justify-center rounded-lg hover:bg-accent/15"><span class="h-5 w-5">${iconMarkup('moreVertical')}</span></button>
                </div>
                ${S.menu === a.id ? `<div class="absolute right-4 top-14 z-30 w-48 overflow-hidden rounded-xl border border-accent bg-surface-raised shadow-modal">
                  <button type="button" data-rename="${a.id}" class="block w-full px-4 py-2.5 text-left text-sm font-bold text-ink hover:bg-accent/10">Rename</button>
                  ${a.is_default ? '' : `<button type="button" data-default="${a.id}" class="block w-full px-4 py-2.5 text-left text-sm font-bold text-ink hover:bg-accent/10">Make default</button>`}
                  <button type="button" data-remove="${a.id}" class="block w-full px-4 py-2.5 text-left text-sm font-bold text-danger hover:bg-danger-soft">Remove</button></div>` : ''}
                <div class="mt-4 flex items-end justify-between">
                  <div><p class="text-xs font-bold uppercase text-ink-muted">Received</p><p class="font-display text-2xl font-extrabold tabular-nums text-accent">${money(a.received)}</p></div>
                  <p class="text-sm font-semibold text-ink-secondary">${a.orders.toLocaleString('en-PK')} orders</p>
                </div>
                <p class="mt-2 text-xs text-ink-muted">${a.type === 'cash' ? 'Counted in the Cash Box.' : 'Not counted in the Cash Box.'}</p>
              </div>`).join('')}
          </div>
          ${S.accounts.length ? '' : '<p class="rounded-2xl border border-dashed border-border p-10 text-center text-sm text-ink-muted">No accounts yet. Add one to start.</p>'}
        </div>
      </div>`;
    wire();
  }

  function wire() {
    root.querySelectorAll('[data-preset]').forEach((b) => b.addEventListener('click', () => {
      S.preset = b.dataset.preset; S.custom = { from: S.range.from, to: S.range.to };
      S.range = rangeForPreset(S.preset, S.todayKey, S.custom); load();
    }));
    root.querySelector('[data-from]')?.addEventListener('change', (e) => { S.custom = { from: e.target.value, to: S.range.to }; S.range = rangeForPreset('custom', S.todayKey, S.custom); load(); });
    root.querySelector('[data-to]')?.addEventListener('change', (e) => { S.custom = { from: S.range.from, to: e.target.value }; S.range = rangeForPreset('custom', S.todayKey, S.custom); load(); });
    root.querySelector('[data-add]').addEventListener('click', openAdd);
    root.querySelectorAll('[data-menu]').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); S.menu = S.menu === Number(b.dataset.menu) ? null : Number(b.dataset.menu); draw(); }));
    const find = (id) => S.accounts.find((a) => a.id === Number(id));
    root.querySelectorAll('[data-rename]').forEach((b) => b.addEventListener('click', () => openRename(find(b.dataset.rename))));
    root.querySelectorAll('[data-default]').forEach((b) => b.addEventListener('click', () => run(() => posApi.accounts.setDefault({ id: Number(b.dataset.default) }), 'Default account changed.')));
    root.querySelectorAll('[data-remove]').forEach((b) => b.addEventListener('click', async () => {
      const a = find(b.dataset.remove);
      const ok = await confirmAction({ title: `Remove ${a.name}?`, message: 'It will be hidden from New Order. Old orders and reports are not changed.', confirmLabel: 'Remove', tone: 'danger' });
      if (ok) run(() => posApi.accounts.archive({ id: a.id }), 'Account removed.');
    }));
    root.addEventListener('click', () => { if (S.menu != null) { S.menu = null; draw(); } }, { once: true });
  }

  async function run(fn, okMsg) {
    S.menu = null;
    try { await fn(); toaster.success(okMsg); window.dispatchEvent(new Event('pos:data-changed')); } catch (e) { toaster.error(e.message); }
    load();
  }

  function openAdd() {
    let type = 'wallet';
    const dlg = openDialog({ title: 'Add Account', maxWidth: 'max-w-lg' });
    const paint = (name = '', error = '') => {
      dlg.body.innerHTML = `
        <p class="mb-2 text-xs font-bold uppercase tracking-wide text-ink-muted">Quick pick</p>
        <div class="mb-4 flex flex-wrap gap-2">${QUICK.filter((q) => !S.accounts.some((a) => a.name.toLowerCase() === q.name.toLowerCase())).map((q) => `<button type="button" data-quick="${esc(q.name)}|${q.type}" class="${chip(false, '!py-1.5')}">${esc(q.name)}</button>`).join('')}</div>
        <label class="block text-xs font-bold uppercase tracking-wide text-ink-muted">Account name
          <input data-name type="text" maxlength="40" value="${esc(name)}" placeholder="e.g. JazzCash" class="${inputCls} mt-1 font-semibold" /></label>
        <p class="mb-1 mt-4 text-xs font-bold uppercase tracking-wide text-ink-muted">Type</p>
        <div class="grid grid-cols-3 gap-2">${TYPES.map((t) => `<button type="button" data-type="${t.id}" class="${chip(type === t.id)}">${t.label}</button>`).join('')}</div>
        ${error ? `<p class="mt-3 rounded-xl bg-danger-soft px-3 py-2 text-sm font-semibold text-danger">${esc(error)}</p>` : ''}
        <div class="mt-5 flex justify-end gap-2"><button type="button" data-cancel class="${btnSecondary}">Cancel</button><button type="button" data-save class="${btnPrimary}">Add Account</button></div>`;
      dlg.body.querySelectorAll('[data-quick]').forEach((b) => b.addEventListener('click', () => { const [n, t] = b.dataset.quick.split('|'); type = t; paint(n); }));
      dlg.body.querySelectorAll('[data-type]').forEach((b) => b.addEventListener('click', () => { type = b.dataset.type; paint(dlg.body.querySelector('[data-name]').value); }));
      dlg.body.querySelector('[data-cancel]').addEventListener('click', () => dlg.close());
      dlg.body.querySelector('[data-save]').addEventListener('click', async () => {
        const n = dlg.body.querySelector('[data-name]').value.trim();
        if (!n) return paint(n, 'Please write the account name.');
        try { await posApi.accounts.create({ name: n, type }); dlg.close(); toaster.success('Account added.'); window.dispatchEvent(new Event('pos:data-changed')); load(); } catch (e) { paint(n, e.message); }
      });
      dlg.body.querySelector('[data-name]').addEventListener('keydown', (e) => { if (e.key === 'Enter') dlg.body.querySelector('[data-save]').click(); });
    };
    paint();
    setTimeout(() => dlg.body.querySelector('[data-name]')?.focus(), 30);
  }

  function openRename(a) {
    S.menu = null;
    const dlg = openDialog({ title: 'Rename Account', maxWidth: 'max-w-md' });
    dlg.body.innerHTML = `<input data-name type="text" maxlength="40" value="${esc(a.name)}" class="${inputCls} font-semibold" />
      <p data-err class="mt-3 hidden rounded-xl bg-danger-soft px-3 py-2 text-sm font-semibold text-danger"></p>
      <div class="mt-5 flex justify-end gap-2"><button type="button" data-cancel class="${btnSecondary}">Cancel</button><button type="button" data-save class="${btnPrimary}">Save</button></div>`;
    dlg.body.querySelector('[data-cancel]').addEventListener('click', () => dlg.close());
    const save = async () => {
      try { await posApi.accounts.rename({ id: a.id, name: dlg.body.querySelector('[data-name]').value }); dlg.close(); toaster.success('Renamed.'); load(); } catch (e) { const el = dlg.body.querySelector('[data-err]'); el.textContent = e.message; el.classList.remove('hidden'); }
    };
    dlg.body.querySelector('[data-save]').addEventListener('click', save);
    dlg.body.querySelector('[data-name]').addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
    setTimeout(() => dlg.body.querySelector('[data-name]')?.select(), 30);
  }

  boot();
  return root;
}
