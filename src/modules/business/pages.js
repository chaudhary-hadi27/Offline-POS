'use strict';

import { posApi } from '../../shell/posApi.js';
import { toaster } from '../../shell/toast.js';
import { iconMarkup } from '../../shell/icons.js';
import {
  esc, money, signedMoney, fmtDate, fmtStamp, openFullPage, openDialog, chip, btnPrimary, btnSecondary, inputCls,
  KIND_LABEL, PRESETS, rangeForPreset, periodLabel,
} from './ui.js';
import { openCloseDayDialog, openMissingOrderDialog } from './dialogs.js';

/* ================================================================ Items page */
/**
 * Every item of the added categories with what it sold. Hide / Unhide from the 3-dot menu.
 * `hidden` is a Set of item keys and `onHide(key, hide)` saves the change.
 */
export function openItemsPage({ items, hidden, onHide, categories, range, onClose }) {
  let query = '';
  let cat = '';
  let showHidden = false;
  const page = openFullPage({ title: 'Items sold', subtitle: periodLabel(range), onClose });

  function draw() {
    const inScope = items.filter((i) => (!cat || i.category === cat) && (!query || i.name.toLowerCase().includes(query.toLowerCase())));
    const rows = inScope.filter((i) => showHidden || !hidden.has(i.key));
    const hiddenCount = items.filter((i) => hidden.has(i.key)).length;
    const total = rows.filter((i) => !hidden.has(i.key)).reduce((s, i) => s + i.sales, 0);
    const qty = rows.filter((i) => !hidden.has(i.key)).reduce((s, i) => s + i.qty, 0);
    const max = Math.max(1, ...rows.map((i) => i.sales));
    page.body.innerHTML = `
      <div class="mx-auto w-full max-w-5xl px-6 py-5">
        <div class="mb-4 flex flex-wrap items-center gap-2">
          <input data-q type="search" value="${esc(query)}" placeholder="Search item..." class="${inputCls} !w-64 !py-2" />
          <select data-cat class="${inputCls} !w-52 !py-2"><option value="">All categories</option>${categories.map((c) => `<option value="${esc(c)}" ${cat === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
          ${hiddenCount ? `<label class="flex items-center gap-2 text-sm font-semibold text-ink-secondary"><input data-hidden type="checkbox" ${showHidden ? 'checked' : ''} class="h-4 w-4 accent-[var(--accent)]" /> Show hidden (${hiddenCount})</label>` : ''}
          <div class="ml-auto text-right"><p class="text-xs font-bold uppercase text-ink-muted">${qty.toLocaleString('en-PK')} sold</p><p class="font-display text-xl font-extrabold text-accent">${money(total)}</p></div>
        </div>
        ${rows.length ? `
        <div class="overflow-hidden rounded-2xl border border-border bg-surface">
          <table class="w-full text-sm">
            <thead class="bg-surface-raised text-left text-xs font-bold uppercase text-ink-muted"><tr><th class="px-4 py-3">Item</th><th class="px-4 py-3 text-right">Sold</th><th class="px-4 py-3 text-right">Amount</th><th class="w-12"></th></tr></thead>
            <tbody>${rows.map((i) => `
              <tr class="border-t border-border ${hidden.has(i.key) ? 'opacity-50' : ''}">
                <td class="px-4 py-3"><p class="font-bold text-ink">${esc(i.name)}${hidden.has(i.key) ? ' <span class="text-xs font-semibold text-ink-muted">(hidden)</span>' : ''}</p>
                  <p class="text-xs text-ink-secondary">${esc(i.category)}</p>
                  <div class="mt-1 h-1.5 w-full max-w-xs rounded-full bg-surface-raised"><div class="h-1.5 rounded-full bg-accent" style="width:${i.sales ? Math.max(3, (i.sales / max) * 100) : 0}%"></div></div></td>
                <td class="px-4 py-3 text-right font-bold text-ink">${i.qty.toLocaleString('en-PK')}</td>
                <td class="px-4 py-3 text-right font-extrabold text-accent">${money(i.sales)}</td>
                <td class="px-2 py-3 text-right"><button type="button" data-toggle="${esc(i.key)}" title="${hidden.has(i.key) ? 'Unhide' : 'Hide'}" aria-label="${hidden.has(i.key) ? 'Unhide' : 'Hide'} ${esc(i.name)}" class="rounded-lg border border-border px-2.5 py-1 text-xs font-bold text-ink-secondary hover:border-accent hover:text-accent">${hidden.has(i.key) ? 'Unhide' : 'Hide'}</button></td>
              </tr>`).join('')}</tbody>
          </table>
        </div>` : '<div class="rounded-2xl border border-dashed border-border bg-surface p-12 text-center text-sm text-ink-muted">No items to show.</div>'}
      </div>`;
    const q = page.body.querySelector('[data-q]');
    q.addEventListener('input', () => { query = q.value; const pos = q.selectionStart; draw(); const n = page.body.querySelector('[data-q]'); n.focus(); n.setSelectionRange(pos, pos); });
    page.body.querySelector('[data-cat]').addEventListener('change', (e) => { cat = e.target.value; draw(); });
    page.body.querySelector('[data-hidden]')?.addEventListener('change', (e) => { showHidden = e.target.checked; draw(); });
    page.body.querySelectorAll('[data-toggle]').forEach((b) => b.addEventListener('click', () => {
      const key = b.dataset.toggle;
      const hide = !hidden.has(key);
      hide ? hidden.add(key) : hidden.delete(key);
      onHide(key, hide);
      draw();
    }));
  }
  draw();
  return page;
}

/* ================================================================ Sales page */
/** Orders of the period: what each customer gave, what came back, and the notes in total. */
export function openSalesPage({ range, onClose }) {
  const page = openFullPage({ title: 'Total Sales', subtitle: periodLabel(range), onClose });
  let data = null;
  let rows = [];
  let pageNo = 1;

  async function load(more = false) {
    try {
      data = await posApi.business.sales({ from: range.from, to: range.to, page: pageNo, pageSize: 40 });
      rows = more ? rows.concat(data.rows) : data.rows;
    } catch (e) { page.body.innerHTML = `<p class="p-10 text-center text-sm text-danger">${esc(e.message)}</p>`; return; }
    draw();
  }

  const notesText = (n) => (n ? Object.keys(n).sort((a, b) => b - a).map((d) => `${n[d]} × ${Number(d).toLocaleString('en-PK')}`).join(', ') : '');
  const notesTable = (title, list, tone) => `
    <div class="rounded-2xl border border-border bg-surface p-4">
      <p class="mb-2 text-xs font-bold uppercase tracking-wide text-ink-muted">${title}</p>
      ${list.length ? `<div class="space-y-1">${list.map((n) => `<div class="flex justify-between text-sm"><span class="font-semibold text-ink">Rs ${n.denom.toLocaleString('en-PK')}</span><span class="font-extrabold ${tone}">× ${n.count}</span></div>`).join('')}</div>` : '<p class="text-sm text-ink-muted">No notes recorded.</p>'}
    </div>`;

  function draw() {
    const s = data.summary;
    page.body.innerHTML = `
      <div class="mx-auto w-full max-w-5xl px-6 py-5">
        <div class="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
          ${[['Total sales', s.totalSales, 'text-accent'], ['Cash received', s.cashReceived, 'text-ink'], ['Change returned', s.changeReturned, 'text-ink'], ['Change not returned', s.notReturned, s.notReturned ? 'text-warning' : 'text-ink']]
            .map(([l, v, c]) => `<div class="rounded-2xl border border-border bg-surface p-4"><p class="text-xs font-bold uppercase text-ink-muted">${l}</p><p class="mt-1 text-xl font-extrabold ${c}">${money(v)}</p></div>`).join('')}
        </div>
        <div class="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-2">${notesTable('Notes received', s.notesReceived, 'text-success')}${notesTable('Notes returned', s.notesReturned, 'text-danger')}</div>
        <h2 class="mb-2 font-display text-lg font-extrabold text-ink">${s.orders.toLocaleString('en-PK')} orders</h2>
        ${rows.length ? `
        <div class="overflow-x-auto rounded-2xl border border-border bg-surface">
          <table class="w-full min-w-[760px] text-sm">
            <thead class="bg-surface-raised text-left text-xs font-bold uppercase text-ink-muted"><tr><th class="px-4 py-3">Order</th><th class="px-4 py-3">Time</th><th class="px-4 py-3">Paid by</th><th class="px-4 py-3 text-right">Bill</th><th class="px-4 py-3 text-right">Received</th><th class="px-4 py-3 text-right">Returned</th></tr></thead>
            <tbody>${rows.map((r) => `
              <tr class="border-t border-border">
                <td class="px-4 py-3 font-bold text-ink">#${r.id}${r.missed ? ' <span class="ml-1 rounded-full bg-warning-soft px-2 py-0.5 text-[10px] font-bold text-warning">Added later</span>' : ''}<p class="text-xs font-medium text-ink-secondary">${r.items} items</p></td>
                <td class="px-4 py-3 text-ink-secondary">${esc(fmtStamp(r.at))}</td>
                <td class="px-4 py-3 text-ink">${esc(r.account)}</td>
                <td class="px-4 py-3 text-right font-extrabold text-ink">${money(r.total)}</td>
                <td class="px-4 py-3 text-right">${r.cashReceived != null ? `<span class="font-bold text-ink">${money(r.cashReceived)}</span><p class="text-[11px] text-ink-secondary">${esc(notesText(r.receivedNotes))}</p>` : '<span class="text-ink-muted">-</span>'}</td>
                <td class="px-4 py-3 text-right">${r.cashReceived != null ? `<span class="font-bold text-ink">${money(r.changeReturned || 0)}</span><p class="text-[11px] text-ink-secondary">${esc(notesText(r.returnedNotes))}</p>` : '<span class="text-ink-muted">-</span>'}</td>
              </tr>`).join('')}</tbody>
          </table>
        </div>
        ${data.total > rows.length ? `<div class="mt-4 text-center"><button type="button" data-more class="${btnSecondary}">Show more (${data.total - rows.length} left)</button></div>` : ''}`
        : '<div class="rounded-2xl border border-dashed border-border bg-surface p-12 text-center text-sm text-ink-muted">No orders in this period.</div>'}
      </div>`;
    page.body.querySelector('[data-more]')?.addEventListener('click', () => { pageNo += 1; load(true); });
  }
  load();
  return page;
}

/* ============================================================== History page */
export function openHistoryPage({ tab = 'petty', preset = 'today', range, todayKey, dayStartHHMM, onChanged, onClose }) {
  const state = { tab, preset, custom: { ...range }, range: { ...range }, kind: 'all', category: '', search: '', showVoided: true, page: 1 };
  const page = openFullPage({ title: 'History', subtitle: periodLabel(state.range), onClose });
  let petty = null;
  let days = null;

  const applyPreset = (p) => { state.preset = p; state.range = rangeForPreset(p, todayKey, state.custom); state.page = 1; };

  async function load() {
    page.setTitle('History', periodLabel(state.range));
    try {
      if (state.tab === 'petty') {
        petty = await posApi.business.listPetty({ from: state.range.from, to: state.range.to, kind: state.kind, category: state.category, search: state.search, includeVoided: state.showVoided, page: state.page, pageSize: 30 });
      } else {
        days = await posApi.business.listDays({ from: state.range.from, to: state.range.to });
      }
    } catch (e) { toaster.error(e.message); }
    draw();
  }

  function filterBar() {
    return `
      <div class="flex flex-wrap items-center gap-2">
        ${PRESETS.map((p) => `<button type="button" data-preset="${p.id}" class="${chip(state.preset === p.id, '!py-1.5')}">${p.label}</button>`).join('')}
        ${state.preset === 'custom' ? `
          <input data-from type="date" value="${state.custom.from}" max="${todayKey}" class="${inputCls} !w-40 !py-1.5" />
          <span class="text-ink-muted">to</span>
          <input data-to type="date" value="${state.custom.to}" max="${todayKey}" class="${inputCls} !w-40 !py-1.5" />` : ''}
      </div>`;
  }

  function draw() {
    const scrollTop = page.body.scrollTop;
    page.body.innerHTML = `
      <div class="mx-auto w-full max-w-6xl px-6 py-5">
        <div class="mb-4 flex gap-2">
          <button type="button" data-tab="petty" class="${chip(state.tab === 'petty')}">Petty Cash</button>
          <button type="button" data-tab="days" class="${chip(state.tab === 'days')}">Daily Cash</button>
        </div>
        <div class="mb-4 rounded-2xl border border-border bg-surface p-4">${filterBar()}
          ${state.tab === 'petty' ? `
          <div class="mt-3 flex flex-wrap items-center gap-2">
            <select data-kind class="${inputCls} !w-48 !py-2"><option value="all">All types</option>${['topup', 'spend', 'till_spend', 'return'].map((k) => `<option value="${k}" ${state.kind === k ? 'selected' : ''}>${KIND_LABEL[k].en}</option>`).join('')}</select>
            <select data-cat class="${inputCls} !w-56 !py-2"><option value="">All categories</option>${(petty?.categories || []).map((c) => `<option value="${esc(c)}" ${state.category === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
            <input data-search type="search" value="${esc(state.search)}" placeholder="Search note, name..." class="${inputCls} !w-60 !py-2" />
            <label class="flex items-center gap-2 text-sm font-semibold text-ink-secondary"><input data-voided type="checkbox" ${state.showVoided ? 'checked' : ''} class="h-4 w-4 accent-[var(--accent)]" /> Show cancelled</label>
          </div>` : ''}
        </div>
        ${state.tab === 'petty' ? pettyTable() : daysTable()}
      </div>`;
    page.body.scrollTop = scrollTop;
    wire();
  }

  function pettyTable() {
    if (!petty) return '';
    const s = petty.summary;
    return `
      <div class="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        ${[['Top-ups', s.topups, 'text-info'], ['Spent', s.spent, 'text-danger'], ['Returned', s.returned, 'text-success'], ['Petty cash left', s.balance, 'text-ink']]
          .map(([l, v, c]) => `<div class="rounded-2xl border border-border bg-surface p-4"><p class="text-xs font-bold uppercase text-ink-muted">${l}</p><p class="mt-1 text-xl font-extrabold ${c}">${money(v)}</p></div>`).join('')}
      </div>
      ${petty.rows.length ? `
      <div class="overflow-hidden rounded-2xl border border-border bg-surface">
        <table class="w-full text-sm">
          <thead class="bg-surface-raised text-left text-xs font-bold uppercase text-ink-muted"><tr><th class="px-4 py-3">When</th><th class="px-4 py-3">Type</th><th class="px-4 py-3">Details</th><th class="px-4 py-3 text-right">Amount</th><th class="px-4 py-3"></th></tr></thead>
          <tbody>${petty.rows.map((r) => {
            const k = KIND_LABEL[r.kind] || KIND_LABEL.spend;
            const plus = r.kind === 'topup' || r.kind === 'opening';
            return `<tr class="border-t border-border ${r.voided_at ? 'opacity-55' : ''}">
              <td class="px-4 py-3 text-ink-secondary">${esc(fmtStamp(r.at))}</td>
              <td class="px-4 py-3"><span class="font-bold ${k.tone}">${k.en}</span></td>
              <td class="px-4 py-3"><p class="font-semibold text-ink ${r.voided_at ? 'line-through' : ''}">${esc(r.category || '')}</p>
                <p class="text-xs text-ink-secondary">${esc([r.paid_to, r.note].filter(Boolean).join(' · '))}</p>
                ${r.voided_at ? `<p class="text-xs font-semibold text-danger">Cancelled: ${esc(r.void_reason || '')}</p>` : ''}</td>
              <td class="px-4 py-3 text-right font-extrabold ${r.voided_at ? 'line-through' : ''} ${plus ? 'text-info' : r.kind === 'return' ? 'text-success' : 'text-danger'}">${money(r.amount)}</td>
              <td class="px-4 py-3 text-right">${!r.voided_at && r.kind !== 'opening' ? `<button type="button" data-void="${r.id}" class="rounded-lg border border-border px-2.5 py-1 text-xs font-bold text-ink-secondary hover:border-danger hover:text-danger">Cancel</button>` : ''}</td></tr>`;
          }).join('')}</tbody>
        </table>
      </div>
      ${petty.total > petty.page * petty.pageSize ? `<div class="mt-4 text-center"><button type="button" data-more class="${btnSecondary}">Show more (${petty.total - petty.page * petty.pageSize} left)</button></div>` : ''}`
      : `<div class="rounded-2xl border border-dashed border-border bg-surface p-12 text-center text-sm text-ink-muted">No petty cash entries for this period.</div>`}`;
  }

  function daysTable() {
    if (!days) return '';
    return `
      <div class="overflow-x-auto rounded-2xl border border-border bg-surface">
        <table class="w-full min-w-[900px] text-sm">
          <thead class="bg-surface-raised text-left text-xs font-bold uppercase text-ink-muted"><tr>
            <th class="px-4 py-3">Business day</th><th class="px-4 py-3 text-right">Opening</th><th class="px-4 py-3 text-right">Cash sales</th>
            <th class="px-4 py-3 text-right">To petty</th><th class="px-4 py-3 text-right">Paid from box</th><th class="px-4 py-3 text-right">Should be</th>
            <th class="px-4 py-3 text-right">Counted</th><th class="px-4 py-3 text-right">Difference</th><th class="px-4 py-3"></th></tr></thead>
          <tbody>${days.map((d, i) => {
            const diff = d.difference;
            const tone = diff == null ? 'text-ink-muted' : Math.abs(diff) < 0.5 ? 'text-success' : diff > 0 ? 'text-warning' : 'text-danger';
            return `<tr class="border-t border-border">
              <td class="px-4 py-3 font-bold text-ink">${esc(fmtDate(d.date))}${!d.openingSet ? '<p class="text-[11px] font-medium text-warning">Opening not confirmed</p>' : ''}</td>
              <td class="px-4 py-3 text-right">${money(d.opening)}</td><td class="px-4 py-3 text-right">${money(d.cashSales)}</td>
              <td class="px-4 py-3 text-right">${money(d.toPetty)}</td><td class="px-4 py-3 text-right">${money(d.directSpend)}</td>
              <td class="px-4 py-3 text-right font-bold">${money(d.expected)}</td>
              <td class="px-4 py-3 text-right font-bold">${d.counted == null ? '<span class="text-warning">Not counted</span>' : money(d.counted)}</td>
              <td class="px-4 py-3 text-right font-extrabold ${tone}">${diff == null ? '-' : Math.abs(diff) < 0.5 ? 'Matched' : signedMoney(diff)}
                ${d.reason ? `<p class="text-[11px] font-medium text-ink-secondary">${esc(d.reason)}</p>` : ''}</td>
              <td class="px-4 py-3 text-right whitespace-nowrap">
                <button type="button" data-count="${i}" class="rounded-lg border border-border px-2.5 py-1 text-xs font-bold text-ink hover:border-accent hover:text-accent">${d.counted == null ? 'Count' : 'Edit count'}</button>
                ${diff != null && diff > 0.5 ? `<button type="button" data-missing="${i}" class="ml-1 rounded-lg bg-accent px-2.5 py-1 text-xs font-bold text-accent-ink">Add missing order</button>` : ''}
              </td></tr>`;
          }).join('')}</tbody>
        </table>
      </div>`;
  }

  function wire() {
    page.body.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => { state.tab = b.dataset.tab; state.page = 1; load(); }));
    page.body.querySelectorAll('[data-preset]').forEach((b) => b.addEventListener('click', () => { applyPreset(b.dataset.preset); load(); }));
    const clampCustom = () => {
      let { from, to } = state.custom;
      if (!from || !to) { from = from || to || todayKey; to = to || from; }
      if (from > todayKey) from = todayKey;
      if (to > todayKey) to = todayKey;
      if (to < from) [from, to] = [to, from];
      state.custom = { from, to };
    };
    page.body.querySelector('[data-from]')?.addEventListener('change', (e) => { state.custom.from = e.target.value; clampCustom(); applyPreset('custom'); load(); });
    page.body.querySelector('[data-to]')?.addEventListener('change', (e) => { state.custom.to = e.target.value; clampCustom(); applyPreset('custom'); load(); });
    page.body.querySelector('[data-kind]')?.addEventListener('change', (e) => { state.kind = e.target.value; state.page = 1; load(); });
    page.body.querySelector('[data-cat]')?.addEventListener('change', (e) => { state.category = e.target.value; state.page = 1; load(); });
    page.body.querySelector('[data-voided]')?.addEventListener('change', (e) => { state.showVoided = e.target.checked; load(); });
    const search = page.body.querySelector('[data-search]');
    search?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { state.search = search.value.trim(); state.page = 1; load(); } });
    search?.addEventListener('change', () => { state.search = search.value.trim(); state.page = 1; load(); });
    page.body.querySelector('[data-more]')?.addEventListener('click', async () => {
      state.page += 1;
      const more = await posApi.business.listPetty({ from: state.range.from, to: state.range.to, kind: state.kind, category: state.category, search: state.search, includeVoided: state.showVoided, page: state.page, pageSize: 30 });
      petty.rows = petty.rows.concat(more.rows); petty.page = more.page; draw();
    });
    page.body.querySelectorAll('[data-void]').forEach((b) => b.addEventListener('click', () => askVoid(Number(b.dataset.void))));
    page.body.querySelectorAll('[data-count]').forEach((b) => b.addEventListener('click', () => {
      const d = days[Number(b.dataset.count)];
      openCloseDayDialog({ day: d, onSaved: () => { onChanged?.(); load(); } });
    }));
    page.body.querySelectorAll('[data-missing]').forEach((b) => b.addEventListener('click', () => {
      const d = days[Number(b.dataset.missing)];
      openMissingOrderDialog({ date: d.date, isCurrentDay: d.date === todayKey, dayStartHHMM, suggestedAmount: d.difference, onSaved: () => { onChanged?.(); load(); } });
    }));
  }

  function askVoid(id) {
    const REASONS = ['Entered by mistake', 'Wrong amount', 'Entered twice', 'Other'];
    let reason = '';
    const dlg = openDialog({ title: 'Cancel this entry?', subtitle: 'The entry stays in history, marked as cancelled.', maxWidth: 'max-w-md' });
    dlg.body.innerHTML = `
      <div class="grid grid-cols-2 gap-2">${REASONS.map((r) => `<button type="button" data-r="${r}" class="${chip(false)}">${r}</button>`).join('')}</div>
      <input data-note type="text" maxlength="100" placeholder="Add a detail (optional)" class="${inputCls} mt-3 font-semibold" />
      <p data-err class="mt-3 hidden rounded-xl bg-danger-soft px-3 py-2 text-sm font-semibold text-danger"></p>
      <div class="mt-5 flex justify-end gap-2"><button type="button" data-no class="${btnSecondary}">Keep it</button><button type="button" data-yes class="${btnPrimary}">Cancel entry</button></div>`;
    dlg.body.querySelectorAll('[data-r]').forEach((b) => b.addEventListener('click', () => {
      reason = b.dataset.r;
      dlg.body.querySelectorAll('[data-r]').forEach((x) => { x.className = chip(x === b); });
    }));
    dlg.body.querySelector('[data-no]').addEventListener('click', () => dlg.close());
    dlg.body.querySelector('[data-yes]').addEventListener('click', async () => {
      const err = dlg.body.querySelector('[data-err]');
      if (!reason) { err.textContent = 'Please choose a reason.'; err.classList.remove('hidden'); return; }
      const note = dlg.body.querySelector('[data-note]').value.trim();
      try {
        const res = await posApi.business.voidPetty({ id, reason: note ? `${reason}: ${note}` : reason });
        dlg.close();
        if (res?.affectsCountedDay) toaster.show('Cancelled. That day was already counted - count it again.', { duration: 4200 });
        else toaster.success('Entry cancelled.');
        onChanged?.(); load();
      } catch (e) { err.textContent = e.message; err.classList.remove('hidden'); }
    });
  }

  load();
  return page;
}
