'use strict';

import { esc, openDialog, btnPrimary, btnSecondary, inputCls } from './ui.js';
import { formatPkr } from './pkrFormat.js';
import { hydrateItemImages } from './imageCache.js';

const money = (n) => {
  const num = Number(n) || 0;
  const hasFraction = Math.round(num * 100) % 100 !== 0;
  return `Rs. ${num.toLocaleString('en-PK', {
    minimumFractionDigits: hasFraction ? 2 : 0,
    maximumFractionDigits: 2,
  })}`;
};

function escKey(k) {
  return String(k ?? '').replace(/"/g, '&quot;');
}

/**
 * Restored Complete Order design (previous look) with the new simple interface:
 *   openPaymentPopup({ getLines, setQty, getTotal, isCash, defaultCopies })
 * -> Promise<{ cashReceived, changeReturned, receivedNotes: {}, returnedNotes: {}, copies } | null>
 *
 * Enhancements over the old design:
 *   - plus / minus buttons on every cart line to change quantity (via setQty)
 *   - plus / minus buttons to raise / lower receipt copies
 *   - same cash received / change behavior; notes are {} (not counted here)
 *   - Enter = confirm, Esc = back; keydown stopped so F9 / Esc global shortcuts stay out
 */
export function openPaymentPopup({ getLines, setQty, getTotal, isCash, defaultCopies = 1 }) {
  return new Promise((resolve) => {
    let copies = Math.max(0, Math.min(10, Math.round(Number(defaultCopies) || 0)));
    let tenderedText = '';
    let busy = false;
    let done = false;

    const dlg = openDialog({ title: 'Complete Order', maxWidth: 'max-w-md', onClose: () => { if (!done) resolve(null); } });

    const total = () => Number(getTotal()) || 0;
    const allLines = () => getLines() || [];
    const received = () => tenderedText === '' ? null : Number(tenderedText.replace(/,/g, ''));
    const change = () => { const r = received(); return r != null ? Math.max(0, r - total()) : 0; };

    /** Up to 3 round-up quick amounts above the total. */
    function quickAmounts(t) {
      const steps = t < 500 ? [100, 500, 1000] : [500, 1000, 5000];
      const out = [];
      for (const step of steps) {
        const v = Math.ceil(t / step) * step;
        if (v > t && !out.includes(v)) out.push(v);
      }
      const big = (Math.floor(t / 5000) + 1) * 5000;
      if (out.length < 3 && !out.includes(big)) out.push(big);
      return out.sort((x, y) => x - y).slice(0, 3);
    }

    function thumb(l) {
      if (l.imagePath) return `<img data-image-path="${esc(l.imagePath)}" alt="" class="h-9 w-9 flex-shrink-0 rounded-lg bg-surface-raised object-cover opacity-0 transition-opacity duration-200" />`;
      return `<span class="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg bg-surface-raised text-ink-muted"><span class="h-4 w-4">${esc('✕')}</span></span>`;
    }

    function buildHtml() {
      const ls = allLines();
      if (!ls.length) return null;
      const t = total();
      const r = received();
      const short = r != null && r < t - 0.001;
      const ch = change();

      return `
        <div class="co-scrim absolute inset-0 bg-black/55 backdrop-blur-sm"></div>
        <div class="modal-pop relative z-10 flex max-h-[92vh] w-full max-w-md flex-col rounded-2xl border border-border bg-surface shadow-modal">
          <div class="flex items-center justify-between border-b border-border px-5 py-3">
            <h3 class="font-display text-base font-bold text-ink">Complete Order</h3>
            <button type="button" class="co-close rounded-lg p-1 text-ink-muted hover:text-ink" title="Close (Esc)">
              <span class="block h-5 w-5">${esc('✕')}</span>
            </button>
          </div>

          <div class="min-h-0 flex-1 overflow-y-auto px-5 py-3">
            <div class="flex max-h-44 flex-col gap-2 overflow-y-auto pr-1">
              ${ls.map((l) => {
                const gross = +(l.quantity * l.unitPrice).toFixed(2);
                const net = +(gross).toFixed(2);
                return `
              <div class="flex items-center gap-2.5">
                ${thumb(l)}
                <div class="min-w-0 flex-1">
                  <p class="truncate text-sm font-semibold text-ink">${esc(l.name)}</p>
                  <p class="font-nums text-xs text-ink-muted">${l.quantity} × ${money(l.unitPrice)}</p>
                </div>
                <div class="flex items-center gap-1">
                  <button type="button" data-qty="${escKey(l.key)}:-1" class="ripple-host flex h-7 w-7 items-center justify-center rounded-lg border border-border text-xs font-bold text-ink-secondary hover:border-accent hover:text-accent">−</button>
                  <span class="w-6 text-center text-xs font-extrabold text-ink">${l.quantity}</span>
                  <button type="button" data-qty="${escKey(l.key)}:1" class="ripple-host flex h-7 w-7 items-center justify-center rounded-lg border border-border text-xs font-bold text-ink-secondary hover:border-accent hover:text-accent">+</button>
                </div>
                <span class="font-nums text-sm font-semibold text-ink">${money(net)}</span>
              </div>`;
              }).join('')}
            </div>

            <div class="mt-3 border-t border-border pt-3">
              <div class="flex items-baseline justify-between">
                <span class="text-sm font-semibold text-ink-secondary">Total</span>
                <span class="font-nums text-2xl font-extrabold text-ink">${money(t)}</span>
              </div>
            </div>

            ${isCash ? `
            <div class="co-cash mt-3">
              <label class="mb-1 block text-xs font-semibold text-ink-secondary">Cash received</label>
              <input type="text" inputmode="numeric" autocomplete="off" placeholder="${Math.ceil(t).toLocaleString('en-PK')}"
                class="co-input w-full rounded-xl border border-border bg-surface-raised px-4 py-3 text-right font-nums text-2xl font-bold text-ink focus:border-accent focus:outline-none" value="${tenderedText}" />
              <div class="mt-2 flex flex-wrap gap-1.5">
                <button type="button" data-quick="${Math.ceil(t)}" class="rounded-lg border border-border bg-surface-raised px-3 py-1.5 text-xs font-bold text-ink-secondary hover:border-accent hover:text-accent">Exact</button>
                ${quickAmounts(t).map((q) =>
                  `<button type="button" data-quick="${q}" class="rounded-lg border border-border bg-surface-raised px-3 py-1.5 font-nums text-xs font-bold text-ink-secondary hover:border-accent hover:text-accent">${q.toLocaleString('en-PK')}</button>`
                ).join('')}
              </div>
              <div class="co-result mt-3 flex min-h-[52px] items-center justify-between rounded-xl px-4 py-2"></div>
            </div>` : ''}

            <div class="mt-3 flex items-center justify-between gap-3">
              <div class="flex items-center gap-2">
                <span class="text-sm font-bold text-ink">Print receipts</span>
                <button type="button" data-copies="-1" class="ripple-host flex h-7 w-7 items-center justify-center rounded-lg border border-border text-xs font-bold text-ink-secondary hover:border-accent hover:text-accent">−</button>
                <span class="w-6 text-center text-xs font-extrabold text-ink">${copies}</span>
                <button type="button" data-copies="1" class="ripple-host flex h-7 w-7 items-center justify-center rounded-lg border border-border text-xs font-bold text-ink-secondary hover:border-accent hover:text-accent">+</button>
              </div>
            </div>
          </div>

          <div class="border-t border-border px-5 py-3">
            <div class="flex gap-2">
              <button type="button" class="co-cancel w-full flex-1 rounded-xl border border-border bg-surface-raised py-3 text-base font-bold text-ink hover:bg-surface-hover">Back</button>
              <button type="button" class="co-confirm w-full flex-1 rounded-xl bg-accent py-3 text-base font-bold text-accent-ink shadow-card hover:bg-accent-hover disabled:cursor-not-allowed disabled:bg-border-strong disabled:text-ink-muted">${short ? `Confirm · ${money(t)}` : busy ? 'Saving...' : `Confirm · ${money(t)}`}</button>
            </div>
            <p class="mt-1.5 text-center text-[11px] text-ink-muted">Enter = confirm · Esc = back</p>
          </div>
        </div>`;
    }

    function render() {
      const html = buildHtml();
      if (html === null) { done = true; dlg.close(); resolve(null); return; }
      dlg.body.innerHTML = html;
      hydrateItemImages(dlg.el);
      updateResult();
    }

    function wire() {
      const b = dlg.body;

      b.addEventListener('click', (e) => {
        const btn = e.target.closest('button');
        if (!btn) return;
        if (btn.dataset.qty) {
          const [key, d] = btn.dataset.qty.split(/:(?=-?1$)/);
          const line = allLines().find((l) => l.key === key);
          if (line) setQty(key, line.quantity + Number(d));
          render();
          return;
        }
        if (btn.dataset.quick) {
          const inp = b.querySelector('.co-input');
          tenderedText = Number(btn.dataset.quick).toLocaleString('en-PK');
          if (inp) inp.value = tenderedText;
          updateResult();
          if (inp) inp.focus();
          return;
        }
        if (btn.dataset.copies) {
          copies = Math.max(0, Math.min(10, copies + Number(btn.dataset.copies)));
          render();
          return;
        }
        if (btn.classList.contains('co-cancel') || btn.classList.contains('co-close')) { dlg.close(); return; }
        if (btn.classList.contains('co-confirm')) { confirm(); return; }
      });

      b.addEventListener('input', (e) => {
        if (e.target.matches('.co-input')) {
          const digits = e.target.value.replace(/\D/g, '').slice(0, 9);
          tenderedText = digits === '' ? '' : Number(digits).toLocaleString('en-PK');
          e.target.value = tenderedText;
          updateResult();
        }
      });

      dlg.el.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Escape') { e.preventDefault(); dlg.close(); }
        else if (e.key === 'Enter') { e.preventDefault(); confirm(); }
      });
    }

    function updateResult() {
      const resultEl = dlg.body.querySelector('.co-result');
      const confirmBtn = dlg.body.querySelector('.co-confirm');
      if (!resultEl || !confirmBtn) return;
      const t = total();
      const r = received();
      const ch = change();
      let canConfirm = true;
      let label = `Confirm · ${money(t)}`;
      if (r === null) {
        resultEl.className = 'co-result mt-3 flex min-h-[52px] items-center justify-between rounded-xl bg-surface-raised px-4 py-2';
        resultEl.innerHTML = `<span class="text-sm text-ink-muted">Amount likho — return yahan dikhega</span>`;
        canConfirm = false;
      } else if (r >= t - 0.001) {
        resultEl.className = 'co-result mt-3 flex min-h-[52px] items-center justify-between rounded-xl bg-emerald-500/15 px-4 py-2';
        resultEl.innerHTML = `<span class="text-sm font-semibold text-emerald-400">${ch === 0 ? 'Exact — return nahi' : 'Return'}</span>
          ${ch === 0 ? '' : `<span class="font-nums text-3xl font-extrabold text-emerald-400">${money(ch)}</span>`}`;
        if (ch > 0) label = `Confirm · Return ${money(ch)}`;
      } else {
        const short = +(t - r).toFixed(2);
        resultEl.className = 'co-result mt-3 flex min-h-[52px] items-center justify-between rounded-xl bg-amber-500/15 px-4 py-2';
        resultEl.innerHTML = `<span class="text-sm font-semibold text-amber-400">Kam hain</span>
          <span class="font-nums text-3xl font-extrabold text-amber-400">${money(short)}</span>`;
        canConfirm = false;
      }
      confirmBtn.disabled = !canConfirm || busy;
      confirmBtn.textContent = label;
    }

    function confirm() {
      if (busy) return;
      const t = total();
      const r = received();
      if (isCash && r != null && r < t - 0.001) return;
      busy = true;
      updateResult();
      const ch = change();
      done = true;
      dlg.close();
      resolve({
        cashReceived: isCash && r != null ? r : null,
        changeReturned: isCash ? ch : 0,
        receivedNotes: {},
        returnedNotes: {},
        copies,
      });
    }

    wire();
    render();
  });
}
