'use strict';

import { posApi } from '../../shell/posApi.js';
import { toaster } from '../../shell/toast.js';
import { pkrWordsHint } from '../shared/pkrFormat.js';
import {
  esc, money, signedMoney, fmtDate, fmtTime12, pad2, openDialog, chip, btnPrimary, btnSecondary, inputCls,
  QUICK_AMOUNTS, PETTY_CATEGORIES, DIFF_REASONS, NOTE_DENOMINATIONS,
} from './ui.js';

const digits = (v) => Number(String(v || '').replace(/[^\d.]/g, '')) || 0;

/** Big amount box + quick "add" chips (Rs 100 / 500 / 1,000 ...). */
function amountField(initial = '') {
  return `
    <div data-amt-wrap>
      <label class="mb-1 block text-xs font-bold uppercase tracking-wide text-ink-muted">Amount (Rs.)</label>
      <input data-amt type="text" inputmode="numeric" autocomplete="off" value="${esc(initial)}" placeholder="0"
        class="${inputCls} text-2xl font-extrabold tabular-nums" />
      <p data-amt-words class="mt-1 h-4 text-xs font-semibold text-accent"></p>
      <div class="mt-1 flex flex-wrap gap-2">
        ${QUICK_AMOUNTS.map((a) => `<button type="button" data-quick="${a}" class="rounded-lg border border-border bg-surface-raised px-3 py-1.5 text-xs font-bold text-ink hover:border-accent hover:text-accent">+${a.toLocaleString('en-PK')}</button>`).join('')}
        <button type="button" data-quick="clear" class="rounded-lg px-3 py-1.5 text-xs font-bold text-ink-muted hover:text-danger">Clear</button>
      </div>
    </div>`;
}

function wireAmount(root, onChange = () => {}) {
  const input = root.querySelector('[data-amt]');
  const words = root.querySelector('[data-amt-words]');
  const sync = () => {
    const n = digits(input.value);
    words.textContent = n >= 1000 ? pkrWordsHint(n) || '' : '';
    onChange(n);
  };
  input.addEventListener('input', () => {
    input.value = input.value.replace(/[^\d]/g, '');
    sync();
  });
  root.querySelectorAll('[data-quick]').forEach((b) =>
    b.addEventListener('click', () => {
      const q = b.dataset.quick;
      input.value = q === 'clear' ? '' : String(digits(input.value) + Number(q));
      sync();
      input.focus();
    })
  );
  sync();
  return { input, get: () => digits(input.value), set: (n) => { input.value = n ? String(n) : ''; sync(); } };
}

/* ------------------------------------------------------------------ Petty */
export function openPettyDialog({ mode = 'spend', balance = 0, boxCash = null, date = undefined, onSaved }) {
  let kind = mode; // topup | spend | return
  let source = 'petty'; // petty | box (spend only)
  let category = '';
  const dlg = openDialog({ title: 'Petty Cash', subtitle: date ? `Entry for ${fmtDate(date)}` : undefined, maxWidth: 'max-w-2xl' });

  function paint() {
    const isSpend = kind === 'spend';
    dlg.body.innerHTML = `
      <div class="mb-4 grid grid-cols-3 gap-2">
        ${[['topup', 'Top Up'], ['spend', 'Spend'], ['return', 'Return to Box']]
          .map(([k, a]) => `<button type="button" data-kind="${k}" class="${chip(kind === k)}">${a}</button>`).join('')}
      </div>
      <div class="mb-4 flex items-center justify-between rounded-xl border border-border bg-surface-raised px-4 py-2.5 text-sm">
        <span class="font-semibold text-ink-secondary">${date ? 'In petty cash that day' : 'In petty cash now'}</span>
        <span class="font-extrabold text-ink">${money(balance)}</span>
      </div>
      ${amountField()}
      <p data-hint class="mt-1 hidden rounded-xl bg-warning-soft px-3 py-2 text-xs font-semibold text-ink"></p>
      ${isSpend ? `
        <div class="mt-4">
          <p class="mb-1 text-xs font-bold uppercase tracking-wide text-ink-muted">Paid from</p>
          <div class="grid grid-cols-2 gap-2">
            <button type="button" data-source="petty" class="${chip(source === 'petty')}">Petty Cash</button>
            <button type="button" data-source="box" class="${chip(source === 'box')}">Cash Box</button>
          </div>
        </div>
        <div class="mt-4">
          <p class="mb-1 text-xs font-bold uppercase tracking-wide text-ink-muted">What for?</p>
          <div class="grid grid-cols-2 gap-2 sm:grid-cols-3">
            ${PETTY_CATEGORIES.map((c) => `<button type="button" data-cat="${esc(c.label)}" class="${chip(category === c.label, 'leading-tight')}">${esc(c.label)}</button>`).join('')}
          </div>
        </div>
        <label class="mt-4 block text-xs font-bold uppercase tracking-wide text-ink-muted">Paid to (optional)
          <input data-paidto type="text" maxlength="60" placeholder="e.g. Gas wala, Rickshaw, Staff name" class="${inputCls} mt-1 font-semibold" />
        </label>` : ''}
      <label class="mt-4 block text-xs font-bold uppercase tracking-wide text-ink-muted">Note (optional)
        <input data-note type="text" maxlength="120" placeholder="${isSpend ? 'e.g. 2 cylinders' : kind === 'topup' ? 'e.g. Morning float' : 'e.g. Unused cash'}" class="${inputCls} mt-1 font-semibold" />
      </label>
      <p data-err class="mt-3 hidden rounded-xl bg-danger-soft px-3 py-2 text-sm font-semibold text-danger"></p>
      <div class="mt-5 flex justify-end gap-2">
        <button type="button" data-cancel class="${btnSecondary}">Cancel</button>
        <button type="button" data-save class="${btnPrimary}">${kind === 'topup' ? 'Top Up' : kind === 'return' ? 'Return to Cash Box' : 'Save Expense'}</button>
      </div>`;
    // Live help BEFORE the cashier presses save: tells exactly what to do instead.
    const hint = dlg.body.querySelector('[data-hint]');
    const showHint = (n) => {
      let msg = '';
      if (n > 0 && ((isSpend && source === 'petty') || kind === 'return') && n > balance) {
        msg = `Petty cash has only Rs ${balance.toLocaleString('en-PK')}. ${kind === 'return' ? 'You cannot return more than that.' : 'Choose "Cash Box" above, or top up first.'}`;
      } else if (n > 0 && boxCash != null && (kind === 'topup' || (isSpend && source === 'box')) && n > boxCash) {
        msg = `The cash box should only have Rs ${Math.max(0, Math.round(boxCash)).toLocaleString('en-PK')}. Check the opening cash or the amount.`;
      }
      hint.textContent = msg;
      hint.classList.toggle('hidden', !msg);
    };
    const amt = wireAmount(dlg.body, showHint);
    dlg.body.querySelectorAll('[data-kind]').forEach((b) => b.addEventListener('click', () => { kind = b.dataset.kind; category = ''; paint(); }));
    dlg.body.querySelectorAll('[data-source]').forEach((b) => b.addEventListener('click', () => { source = b.dataset.source; paintKeep(); }));
    dlg.body.querySelectorAll('[data-cat]').forEach((b) => b.addEventListener('click', () => { category = b.dataset.cat; paintKeep(); }));
    dlg.body.querySelector('[data-cancel]').addEventListener('click', () => dlg.close());
    const err = dlg.body.querySelector('[data-err]');
    const save = dlg.body.querySelector('[data-save]');
    save.addEventListener('click', async () => {
      err.classList.add('hidden');
      const amount = amt.get();
      if (!(amount > 0)) return showErr('Please enter the amount.');
      if (isSpend && !category) return showErr('Please choose what the money was spent on.');
      if (((isSpend && source === 'petty') || kind === 'return') && amount > balance) return showErr(`Petty cash has only Rs ${Math.max(0, balance).toLocaleString('en-PK')}.`);
      if (boxCash != null && (kind === 'topup' || (isSpend && source === 'box')) && amount > boxCash + 0.5) return showErr(`The cash box should only have Rs ${Math.max(0, Math.round(boxCash)).toLocaleString('en-PK')}.`);
      save.disabled = true;
      try {
        await posApi.business.addPetty({
          kind: isSpend ? (source === 'box' ? 'till_spend' : 'spend') : kind,
          amount,
          date,
          category: isSpend ? category : undefined,
          note: dlg.body.querySelector('[data-note]').value,
          paidTo: dlg.body.querySelector('[data-paidto]')?.value,
        });
        toaster.success('Saved.');
        dlg.close();
        onSaved?.();
      } catch (e) {
        showErr(e.message);
        save.disabled = false;
      }
    });
    function showErr(m) { err.textContent = m; err.classList.remove('hidden'); }
    function paintKeep() {
      const a = amt.get(), n = dlg.body.querySelector('[data-note]').value, p = dlg.body.querySelector('[data-paidto]')?.value || '';
      paint();
      dlg.body.querySelector('[data-amt]').value = a ? String(a) : '';
      dlg.body.querySelector('[data-amt]').dispatchEvent(new Event('input'));
      dlg.body.querySelector('[data-note]').value = n;
      const pt = dlg.body.querySelector('[data-paidto]'); if (pt) pt.value = p;
    }
  }
  paint();
  setTimeout(() => dlg.body.querySelector('[data-amt]')?.focus(), 30);
}

/* ---------------------------------------------------------------- Opening */
export function openOpeningDialog({ date, current, suggested, estimated = false, onSaved }) {
  const dlg = openDialog({ title: 'Opening Cash', subtitle: `${fmtDate(date)} - cash in the box when the day starts`, maxWidth: 'max-w-lg' });
  dlg.body.innerHTML = `
    ${amountField(current != null ? String(Math.round(current)) : '')}
    ${suggested != null ? `<button type="button" data-use-sug class="${btnSecondary} mt-3 w-full">${estimated ? 'Use estimate' : "Use yesterday's closing"}: ${money(suggested)}</button>
    ${estimated ? '<p class="mt-2 text-xs text-ink-secondary">An earlier day was not counted, so this is an estimate (last counted cash + sales - expenses).</p>' : ''}` : ''}
    <div data-gap class="mt-3 hidden rounded-xl border border-warning/50 bg-warning-soft px-3 py-2.5 text-sm text-ink">
      <p data-gap-text class="font-semibold"></p>
      <label class="mt-2 flex cursor-pointer items-center gap-2 text-xs font-bold"><input data-gap-ok type="checkbox" class="h-4 w-4 accent-[var(--accent)]" /> I checked the cash. Save this amount anyway.</label>
    </div>
    <p data-err class="mt-3 hidden rounded-xl bg-danger-soft px-3 py-2 text-sm font-semibold text-danger"></p>
    <div class="mt-5 flex justify-end gap-2"><button type="button" data-cancel class="${btnSecondary}">Cancel</button><button type="button" data-save class="${btnPrimary}">Save Opening Cash</button></div>`;
  const gapEl = dlg.body.querySelector('[data-gap]');
  const gapText = dlg.body.querySelector('[data-gap-text]');
  const gapOk = dlg.body.querySelector('[data-gap-ok]');
  const entered = () => dlg.body.querySelector('[data-amt]').value !== '';
  // Live check BEFORE saving: a number different from the last counted cash is a "previous difference".
  const checkGap = (n) => {
    const diff = suggested != null && entered() ? Math.round((n - suggested) * 100) / 100 : 0;
    const show = Math.abs(diff) >= 0.5;
    gapEl.classList.toggle('hidden', !show);
    if (show) gapText.textContent = `This is ${money(Math.abs(diff))} ${diff > 0 ? 'more' : 'less'} than ${estimated ? 'the estimate' : "yesterday's closing"} (${money(suggested)}). Cash may be missing or added outside the system.`;
    else gapOk.checked = false;
    return show;
  };
  const amt = wireAmount(dlg.body, checkGap);
  dlg.body.querySelector('[data-use-sug]')?.addEventListener('click', () => amt.set(Math.round(suggested)));
  dlg.body.querySelector('[data-cancel]').addEventListener('click', () => dlg.close());
  dlg.body.querySelector('[data-save]').addEventListener('click', async () => {
    const err = dlg.body.querySelector('[data-err]');
    err.classList.add('hidden');
    try {
      if (!entered()) throw new Error('Please enter the opening cash.');
      if (checkGap(amt.get()) && !gapOk.checked) throw new Error('The amount differs from the last counted cash. Tick "I checked the cash" to save it.');
      await posApi.business.setOpening({ date, amount: amt.get(), confirmGap: gapOk.checked });
      toaster.success('Opening cash saved.');
      dlg.close();
      onSaved?.();
    } catch (e) { err.textContent = e.message; err.classList.remove('hidden'); }
  });
  setTimeout(() => dlg.body.querySelector('[data-amt]')?.focus(), 30);
}

/* -------------------------------------------------------------- Close day */
export function openCloseDayDialog({ day, onSaved, onMissingOrder, onForgottenExpense }) {
  let counted = day.counted != null ? Math.round(day.counted) : 0;
  let reason = day.reason || '';
  const dlg = openDialog({ title: 'Count & Close Cash', subtitle: fmtDate(day.date), maxWidth: 'max-w-2xl' });
  dlg.body.innerHTML = `
    <div class="mb-4 flex items-center justify-between rounded-xl border border-border bg-surface-raised px-4 py-3">
      <span class="text-sm font-semibold text-ink-secondary">Should be in the box</span>
      <span class="text-xl font-extrabold text-ink">${money(day.expected)}</span>
    </div>
    ${amountField(counted ? String(counted) : '')}
    <details class="mt-3 rounded-xl border border-border bg-surface-raised p-3">
      <summary class="cursor-pointer text-sm font-bold text-ink">Count by notes (Note ginti)</summary>
      <div class="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        ${NOTE_DENOMINATIONS.map((d) => `<label class="text-xs font-bold text-ink-secondary">Rs ${d.toLocaleString('en-PK')} x
          <input data-note-count="${d}" type="text" inputmode="numeric" class="${inputCls} mt-1 !py-2 text-center" placeholder="0" /></label>`).join('')}
        <label class="text-xs font-bold text-ink-secondary">Coins / loose
          <input data-note-loose type="text" inputmode="numeric" class="${inputCls} mt-1 !py-2 text-center" placeholder="0" /></label>
      </div>
    </details>
    <div data-diff class="mt-4 rounded-xl border px-4 py-3 text-sm font-bold"></div>
    <div data-reason-wrap class="mt-4 hidden">
      <p class="mb-1 text-xs font-bold uppercase tracking-wide text-ink-muted">Why is there a difference?</p>
      <div data-reasons class="grid grid-cols-2 gap-2 sm:grid-cols-3"></div>
      <label class="mt-3 block text-xs font-bold uppercase tracking-wide text-ink-muted">Note (optional)
        <input data-note type="text" maxlength="160" value="${esc(day.note || '')}" class="${inputCls} mt-1 font-semibold" /></label>
    </div>
    <p data-err class="mt-3 hidden rounded-xl bg-danger-soft px-3 py-2 text-sm font-semibold text-danger"></p>
    <div class="mt-5 flex flex-wrap justify-end gap-2">
      <button type="button" data-cancel class="${btnSecondary}">Cancel</button>
      <button type="button" data-save class="${btnPrimary}">Close Day</button>
    </div>`;
  const diffEl = dlg.body.querySelector('[data-diff]');
  const wrap = dlg.body.querySelector('[data-reason-wrap]');
  const reasonsEl = dlg.body.querySelector('[data-reasons]');

  function refresh(n) {
    counted = n;
    const diff = Math.round((n - day.expected) * 100) / 100;
    const entered = dlg.body.querySelector('[data-amt]').value !== '';
    if (!entered) { diffEl.className = 'mt-4 rounded-xl border border-border bg-surface-raised px-4 py-3 text-sm font-bold text-ink-muted'; diffEl.textContent = 'Enter the cash you counted.'; wrap.classList.add('hidden'); return; }
    if (Math.abs(diff) < 0.5) {
      diffEl.className = 'mt-4 rounded-xl border border-success/40 bg-success-soft px-4 py-3 text-sm font-bold text-success';
      diffEl.textContent = 'Cash matches. Difference is Rs 0.';
      wrap.classList.add('hidden');
      return;
    }
    const over = diff > 0;
    diffEl.className = `mt-4 rounded-xl border px-4 py-3 text-sm font-bold ${over ? 'border-warning/50 bg-warning-soft text-warning' : 'border-danger/40 bg-danger-soft text-danger'}`;
    diffEl.textContent = over ? `Over by ${money(diff)} - more cash than the system expects.` : `Short by ${money(-diff)} - less cash than the system expects.`;
    wrap.classList.remove('hidden');
    const list = DIFF_REASONS.filter((r) => r.for === 'both' || r.for === (over ? 'over' : 'short'));
    reasonsEl.innerHTML = list.map((r) => `<button type="button" data-reason="${esc(r.label)}" class="${chip(reason === r.label, 'leading-tight')}">${esc(r.label)}</button>`).join('');
    reasonsEl.querySelectorAll('[data-reason]').forEach((b) => b.addEventListener('click', () => { reason = b.dataset.reason; refresh(counted); }));
  }
  const amt = wireAmount(dlg.body, refresh);

  // Note counter feeds the main amount.
  const countInputs = [...dlg.body.querySelectorAll('[data-note-count]'), dlg.body.querySelector('[data-note-loose]')];
  countInputs.forEach((inp) => inp.addEventListener('input', () => {
    inp.value = inp.value.replace(/[^\d]/g, '');
    let total = digits(dlg.body.querySelector('[data-note-loose]').value);
    dlg.body.querySelectorAll('[data-note-count]').forEach((i) => { total += digits(i.value) * Number(i.dataset.noteCount); });
    amt.set(total);
  }));

  dlg.body.querySelector('[data-cancel]').addEventListener('click', () => dlg.close());
  dlg.body.querySelector('[data-save]').addEventListener('click', async () => {
    const err = dlg.body.querySelector('[data-err]');
    err.classList.add('hidden');
    try {
      if (dlg.body.querySelector('[data-amt]').value === '') throw new Error('Please enter the counted cash.');
      const res = await posApi.business.closeDay({ date: day.date, counted: amt.get(), reason, note: dlg.body.querySelector('[data-note]').value });
      dlg.close();
      toaster.success(res.difference === 0 ? 'Day closed. Cash matched.' : `Day closed. Difference ${signedMoney(res.difference)}.`);
      onSaved?.(res);
    } catch (e) {
      err.textContent = e.message; err.classList.remove('hidden');
    }
  });
  refresh(counted);
  setTimeout(() => dlg.body.querySelector('[data-amt]')?.focus(), 30);
}

/* ---------------------------------------------------------- Missing order */
export function openMissingOrderDialog({ date, isCurrentDay, dayStartHHMM = '00:00', suggestedAmount = 0, onSaved }) {
  let mode = 'amount';
  let items = null;
  const picked = new Map(); // id -> {item, qty}
  const now = new Date();
  const defaultTime = isCurrentDay ? `${pad2(now.getHours())}:${pad2(now.getMinutes())}` : dayStartHHMM;
  const dlg = openDialog({
    title: 'Add Missing Order',
    subtitle: fmtDate(date),
    maxWidth: 'max-w-2xl',
  });

  function total() { let t = 0; picked.forEach((p) => { t += p.qty * Number(p.item.price); }); return t; }

  function paint() {
    dlg.body.innerHTML = `
      <p class="mb-4 rounded-xl border border-border bg-surface-raised px-4 py-3 text-sm text-ink-secondary">
        This creates a <strong class="text-ink">real order</strong> inside this business day, so Order History, reports and the cash box all stay correct. It is marked as a missed entry.</p>
      <div class="mb-4 grid grid-cols-2 gap-2">
        <button type="button" data-mode="amount" class="${chip(mode === 'amount')}">Just the amount</button>
        <button type="button" data-mode="items" class="${chip(mode === 'items')}">Pick items</button>
      </div>
      ${mode === 'amount' ? amountField(suggestedAmount > 0 ? String(Math.round(suggestedAmount)) : '') : `
        <input data-search type="text" placeholder="Search item..." class="${inputCls} mb-2" />
        <div data-items class="max-h-64 space-y-1.5 overflow-y-auto pr-1"></div>
        <div class="mt-3 flex items-center justify-between rounded-xl bg-accent/10 px-4 py-2.5"><span class="text-sm font-bold text-ink">Order total</span><span data-total class="text-lg font-extrabold text-accent">${money(total())}</span></div>`}
      <div class="mt-4 grid grid-cols-2 gap-3">
        <label class="text-xs font-bold uppercase tracking-wide text-ink-muted">Time of sale
          <input data-time type="time" value="${defaultTime}" class="${inputCls} mt-1" /></label>
        <label class="text-xs font-bold uppercase tracking-wide text-ink-muted">Note (optional)
          <input data-note type="text" maxlength="100" placeholder="e.g. Table 4 cash" class="${inputCls} mt-1 font-semibold" /></label>
      </div>
      <p class="mt-1 text-[11px] text-ink-muted">Business day starts at ${fmtTime12(dayStartHHMM)}. Times before that belong to the next calendar date of this business day.</p>
      <p data-err class="mt-3 hidden rounded-xl bg-danger-soft px-3 py-2 text-sm font-semibold text-danger"></p>
      <div class="mt-5 flex justify-end gap-2"><button type="button" data-cancel class="${btnSecondary}">Cancel</button><button type="button" data-save class="${btnPrimary}">Add Order</button></div>`;
    dlg.body.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => { mode = b.dataset.mode; paint(); if (mode === 'items') loadItems(); }));
    const amt = mode === 'amount' ? wireAmount(dlg.body) : null;
    if (mode === 'items') { renderItems(''); dlg.body.querySelector('[data-search]').addEventListener('input', (e) => renderItems(e.target.value)); }
    dlg.body.querySelector('[data-cancel]').addEventListener('click', () => dlg.close());
    dlg.body.querySelector('[data-save]').addEventListener('click', async () => {
      const err = dlg.body.querySelector('[data-err]');
      err.classList.add('hidden');
      try {
        const payload = { date, time: dlg.body.querySelector('[data-time]').value, note: dlg.body.querySelector('[data-note]').value };
        if (mode === 'amount') payload.amount = amt.get();
        else payload.lines = [...picked.values()].map((p) => ({ itemId: p.item.id, name: p.item.name, nameUrdu: p.item.name_urdu || null, quantity: p.qty, unitPrice: Number(p.item.price) }));
        const res = await posApi.business.createMissingOrder(payload);
        toaster.success(`Order added. Difference now ${signedMoney(res.day.difference ?? 0)}.`);
        dlg.close();
        onSaved?.(res);
      } catch (e) { err.textContent = e.message; err.classList.remove('hidden'); }
    });
  }

  async function loadItems() {
    if (items) return renderItems('');
    try { items = await posApi.business.menuItems(); } catch { items = []; }
    renderItems('');
  }
  function renderItems(q) {
    const host = dlg.body.querySelector('[data-items]');
    if (!host) return;
    if (!items) { host.innerHTML = '<p class="py-6 text-center text-sm text-ink-muted">Loading menu...</p>'; loadItems(); return; }
    const list = items.filter((i) => !q || `${i.name} ${i.category}`.toLowerCase().includes(q.toLowerCase())).slice(0, 80);
    host.innerHTML = list.map((i) => {
      const qty = picked.get(i.id)?.qty || 0;
      return `<div class="flex items-center justify-between gap-3 rounded-xl border ${qty ? 'border-accent bg-accent/5' : 'border-border bg-surface-raised'} px-3 py-2">
        <div class="min-w-0"><p class="truncate text-sm font-bold text-ink">${esc(i.name)}</p><p class="text-xs text-ink-secondary">${esc(i.category)} · ${money(i.price)}</p></div>
        <div class="flex items-center gap-2">
          <button type="button" data-dec="${i.id}" class="h-9 w-9 rounded-lg border border-border text-lg font-bold text-ink hover:border-accent">-</button>
          <span class="w-6 text-center text-sm font-extrabold text-ink">${qty}</span>
          <button type="button" data-inc="${i.id}" class="h-9 w-9 rounded-lg border border-border text-lg font-bold text-ink hover:border-accent">+</button>
        </div></div>`;
    }).join('') || '<p class="py-6 text-center text-sm text-ink-muted">No items found.</p>';
    const bump = (id, d) => {
      const item = items.find((x) => x.id === id);
      const cur = picked.get(id)?.qty || 0;
      const nq = Math.max(0, cur + d);
      if (nq === 0) picked.delete(id); else picked.set(id, { item, qty: nq });
      dlg.body.querySelector('[data-total]').textContent = money(total());
      renderItems(dlg.body.querySelector('[data-search]').value);
    };
    host.querySelectorAll('[data-inc]').forEach((b) => b.addEventListener('click', () => bump(Number(b.dataset.inc), 1)));
    host.querySelectorAll('[data-dec]').forEach((b) => b.addEventListener('click', () => bump(Number(b.dataset.dec), -1)));
  }
  paint();
  setTimeout(() => dlg.body.querySelector('[data-amt]')?.focus(), 30);
}
